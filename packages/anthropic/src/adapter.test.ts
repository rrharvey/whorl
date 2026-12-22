import type Anthropic from '@anthropic-ai/sdk'
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk'
import { type ModelDelta, type ModelRetryNotice, type ProviderRequest } from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'
import { describe, expect, it } from 'vitest'
import {
  anthropicAdapter,
  type AnthropicAdapterOptions,
  type MessageStreamLike,
  type MessagesClient,
} from './adapter.js'
import { anthropicRenderer } from './render.js'

const REQUEST: ProviderRequest = anthropicRenderer.render({
  model: 'claude-opus-5',
  blocks: [{ role: 'user', parts: [{ kind: 'text', text: 'hello' }] }],
  modelSettings: { maxOutputTokens: 64 },
  tools: [],
})

const USAGE: Anthropic.Usage = {
  input_tokens: 12,
  output_tokens: 3,
  cache_creation_input_tokens: null,
  cache_read_input_tokens: null,
  cache_creation: null,
  inference_geo: null,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: null,
}

const message = (over: Partial<Anthropic.Message> = {}): Anthropic.Message => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5',
  content: [{ type: 'text', text: 'hi there', citations: null }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  stop_details: null,
  container: null,
  usage: USAGE,
  ...over,
})

const textDelta = (text: string): Anthropic.MessageStreamEvent => ({
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'text_delta', text },
})

const thinkingDelta = (text: string): Anthropic.MessageStreamEvent => ({
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'thinking_delta', thinking: text },
})

interface Script {
  readonly events?: readonly Anthropic.MessageStreamEvent[]
  readonly final?: Anthropic.Message
  /** Thrown from the iterator after this many events have been yielded. */
  readonly breakAfter?: number
  readonly failure?: unknown
  /** Each `stream` call consumes one and throws it before yielding anything. */
  readonly connectFailures?: readonly unknown[]
}

type StreamOptions = { readonly signal?: AbortSignal; readonly maxRetries?: number } | undefined

interface Fake extends MessagesClient {
  readonly sent: Anthropic.MessageStreamParams[]
  readonly streamOptions: StreamOptions[]
}

/** The smallest client that still honours the contract the adapter depends on. */
function fakeClient(script: Script = {}): Fake {
  const sent: Anthropic.MessageStreamParams[] = []
  const streamOptions: StreamOptions[] = []
  const events = script.events ?? [textDelta('hi there')]
  const pending = [...(script.connectFailures ?? [])]

  return {
    sent,
    streamOptions,
    messages: {
      stream(params: Anthropic.MessageStreamParams, options?: StreamOptions): MessageStreamLike {
        sent.push(params)
        streamOptions.push(options)
        const refused = pending.shift()
        return {
          async *[Symbol.asyncIterator]() {
            if (refused !== undefined) throw refused
            let yielded = 0
            for (const event of events) {
              if (script.breakAfter !== undefined && yielded >= script.breakAfter) {
                throw script.failure ?? new Error('the stream broke')
              }
              yielded += 1
              yield event
            }
          },
          finalMessage: () => Promise.resolve(script.final ?? message()),
        }
      },
    },
  }
}

const adapter = (script?: Script, over: Partial<AnthropicAdapterOptions> = {}) => {
  const client = fakeClient(script)
  const waits: number[] = []
  const model = anthropicAdapter({
    client,
    // Waits are recorded, never taken, so a test asserting the schedule runs
    // in no time at all. `random: () => 0` makes the backoff exact.
    sleep: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
    random: () => 0,
    ...over,
  })
  return { client, model, waits }
}

describe('the request', () => {
  it('sends the renderer’s bytes and nothing of its own', async () => {
    const { client, model } = adapter()
    await model.send(REQUEST, {})

    // The renderer is the single author of the body. If the adapter built its
    // own params, `renderedHash` would stop covering what went out.
    expect(client.sent[0]).toStrictEqual(
      JSON.parse(new TextDecoder().decode(REQUEST.body)) as unknown,
    )
  })

  it('names its provider', () => {
    expect(adapter().model.providerId).toBe('anthropic')
  })
})

describe('deltas', () => {
  it('hands output and reasoning to the sink, unawaited', async () => {
    const seen: ModelDelta[] = []
    const { model } = adapter({
      events: [textDelta('hi '), thinkingDelta('hmm'), textDelta('there')],
    })
    const response = await model.send(REQUEST, { onDelta: (delta) => seen.push(delta) })

    expect(seen).toStrictEqual([
      { kind: 'output', text: 'hi ' },
      { kind: 'reasoning', text: 'hmm' },
      { kind: 'output', text: 'there' },
    ])
    expect(response.deltaCount).toBe(3)
  })

  it('ignores delta kinds it has no word for', async () => {
    const seen: ModelDelta[] = []
    const { model } = adapter({
      events: [
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 's' },
        },
        textDelta('hi'),
      ],
    })
    const response = await model.send(REQUEST, { onDelta: (delta) => seen.push(delta) })
    expect(seen).toStrictEqual([{ kind: 'output', text: 'hi' }])
    expect(response.deltaCount).toBe(1)
  })

  it('stamps timing at the adapter, before the sink sees anything', async () => {
    let tick = 1_000
    const { model } = adapter(
      { events: [textDelta('a'), textDelta('b')] },
      {
        now: () => (tick += 10),
      },
    )
    const response = await model.send(REQUEST, {
      // A consumer that burns time must not move the numbers.
      onDelta: () => {
        tick += 5_000
      },
    })
    expect(response.firstTokenAt).toBe(1_010)
    expect(response.lastTokenAt).toBe(6_020)
  })

  it('leaves timing absent when nothing streamed', async () => {
    const { model } = adapter({ events: [] })
    const response = await model.send(REQUEST, {})
    expect(response.firstTokenAt).toBeUndefined()
    expect(response.deltaCount).toBe(0)
  })
})

describe('the completed response', () => {
  it('maps usage, and carries the provider’s object verbatim', async () => {
    const { model } = adapter({
      final: message({
        usage: { ...USAGE, cache_read_input_tokens: 900, cache_creation_input_tokens: 40 },
      }),
    })
    const response = await model.send(REQUEST, {})

    expect(response.usage.normalized).toStrictEqual({
      inputTokens: 12,
      outputTokens: 3,
      cacheReadTokens: 900,
      cacheWriteTokens: 40,
    })
    // The framework never reads this. A host's metrics projection might.
    expect(response.usage.provider).toStrictEqual({
      ...USAGE,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 40,
    })
  })

  it('omits a cache field the provider reported nothing for', async () => {
    const { model } = adapter()
    const response = await model.send(REQUEST, {})
    expect('cacheReadTokens' in response.usage.normalized).toBe(false)
  })

  it('maps every stop reason it knows, and calls the rest `other`', async () => {
    const cases: [Anthropic.Message['stop_reason'], string][] = [
      ['end_turn', 'end'],
      ['max_tokens', 'max-tokens'],
      ['model_context_window_exceeded', 'max-tokens'],
      ['stop_sequence', 'stop-sequence'],
      ['tool_use', 'tool-use'],
      ['refusal', 'refusal'],
      ['pause_turn', 'other'],
      [null, 'other'],
    ]
    for (const [provider, expected] of cases) {
      const { model } = adapter({ final: message({ stop_reason: provider }) })
      // oxlint-disable-next-line eslint/no-await-in-loop
      const response = await model.send(REQUEST, {})
      expect(response.stopReason).toBe(expected)
    }
  })

  it('keeps the reasoning block whole, so the renderer can hand it back', async () => {
    const block = {
      type: 'thinking' as const,
      thinking: 'first, …',
      signature: 'sig_abc',
    }
    const { model } = adapter({
      final: message({ content: [block, { type: 'text', text: 'the answer', citations: null }] }),
    })
    const response = await model.send(REQUEST, {})

    expect(response.reasoning?.provider).toBe('anthropic')
    const stored = response.reasoning?.block
    // Serialized whole, not modelled. The provider signed it and refuses a turn
    // that edits it.
    expect(stored?.kind === 'inline' && (JSON.parse(stored.data) as unknown)).toStrictEqual(block)
    expect(stored?.tags).toStrictEqual(['internal'])
  })

  it('turns each text block into its own measured, hashed part', async () => {
    const { model } = adapter({
      final: message({
        content: [
          { type: 'text', text: 'first', citations: null },
          { type: 'text', text: 'second', citations: null },
        ],
      }),
    })
    const response = await model.send(REQUEST, {})
    expect(response.parts.map((part) => (part.kind === 'inline' ? part.data : ''))).toStrictEqual([
      'first',
      'second',
    ])
    expect(response.parts[0]?.tags).toStrictEqual(['model-output'])
    expect(response.parts[0]?.bytes).toBe(5)
  })
})

describe('a stream that breaks', () => {
  it('throws a `ModelStreamError` carrying what had arrived', async () => {
    const { model } = adapter({
      events: [textDelta('half an '), textDelta('answer')],
      breakAfter: 1,
    })

    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return

    expect(thrown.partial.deltaCount).toBe(1)
    expect(
      thrown.partial.parts.map((part) => (part.kind === 'inline' ? part.data : '')),
    ).toStrictEqual(['half an '])
    expect(thrown.code).toBe('stream-broken')
    expect(thrown.retriable).toBe(false)
  })

  it('marks an overload retriable and a bad request not', async () => {
    const overloaded = new APIError(529, { type: 'overloaded_error' }, 'overloaded', undefined)
    const rejected = new APIError(400, { type: 'invalid_request_error' }, 'bad request', undefined)

    for (const [error, retriable] of [
      [overloaded, true],
      [rejected, false],
    ] as const) {
      const { model } = adapter({ events: [textDelta('a')], breakAfter: 0, failure: error })
      // oxlint-disable-next-line eslint/no-await-in-loop
      const thrown = await model.send(REQUEST, {}).catch((caught: unknown) => caught)
      expect(thrown).toBeInstanceOf(ModelStreamError)
      if (!(thrown instanceof ModelStreamError)) return
      expect(thrown.retriable).toBe(retriable)
    }
  })

  it('reports a cancellation as itself, and never as retriable', async () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const { model } = adapter({ events: [textDelta('a')], breakAfter: 0, failure: aborted })

    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return
    expect(thrown.code).toBe('cancelled')
    expect(thrown.retriable).toBe(false)
  })

  it('still says what it spent, from the two places the provider reports it', async () => {
    const start: Anthropic.MessageStreamEvent = {
      type: 'message_start',
      message: message({ usage: { ...USAGE, output_tokens: 0, cache_read_input_tokens: 4 } }),
    }
    const spend: Anthropic.MessageStreamEvent = {
      type: 'message_delta',
      delta: { stop_reason: null, stop_sequence: null, stop_details: null, container: null },
      usage: {
        input_tokens: null,
        output_tokens: 40,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
        output_tokens_details: null,
        server_tool_use: null,
      },
    }
    const { model } = adapter({
      events: [start, textDelta('half an '), spend, textDelta('answer')],
      breakAfter: 3,
    })

    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return

    // The input side comes from `message_start` and the running output from
    // `message_delta`. Without both, an interrupted turn is spend that really
    // happened and that nobody can bill or explain.
    expect(thrown.partial.usage?.normalized).toStrictEqual({
      inputTokens: 12,
      outputTokens: 40,
      cacheReadTokens: 4,
    })
    // A `null` in the delta means "not reported", not "zero", so it must not
    // wipe out what `message_start` already said.
    expect(thrown.partial.usage?.provider).toMatchObject({ input_tokens: 12, output_tokens: 40 })
  })

  it('leaves usage out entirely when the provider reported none', async () => {
    const { model } = adapter({ events: [textDelta('a'), textDelta('b')], breakAfter: 1 })
    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return
    // Absent rather than zeroed. The event never fakes a fact.
    expect(thrown.partial.usage).toBeUndefined()
  })
})

const overloaded = () =>
  new APIError(529, { type: 'overloaded_error' }, 'overloaded', undefined, 'overloaded_error')
const rateLimited = (headers: Record<string, string>) =>
  new APIError(
    429,
    { type: 'rate_limit_error' },
    'rate limited',
    new Headers(headers),
    'rate_limit_error',
  )

describe('retries', () => {
  it('turns the SDK’s own silent retries off on every call', async () => {
    const { client, model } = adapter()
    await model.send(REQUEST, {})
    expect(client.streamOptions).toStrictEqual([{ maxRetries: 0 }])
  })

  it('retries a rate limit and reports what it saw and what it will wait', async () => {
    const seen: ModelRetryNotice[] = []
    const { client, model, waits } = adapter({
      connectFailures: [rateLimited({ 'retry-after-ms': '1200' })],
    })
    const response = await model.send(REQUEST, { onRetry: (retry) => seen.push(retry) })

    expect(response.deltaCount).toBe(1)
    expect(client.sent).toHaveLength(2)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      attempt: 1,
      code: 'rate_limit_error',
      status: 429,
      retryAfterMs: 1200,
      delayMs: 1200,
    })
    expect(waits).toStrictEqual([1200])
  })

  it('reads `retry-after` in seconds', async () => {
    const { model, waits } = adapter({ connectFailures: [rateLimited({ 'retry-after': '2' })] })
    await model.send(REQUEST, {})
    expect(waits).toStrictEqual([2000])
  })

  it('reads `retry-after` as a date, against the injected clock', async () => {
    const at = Date.parse('2026-01-01T00:00:00Z')
    const { model, waits } = adapter(
      { connectFailures: [rateLimited({ 'retry-after': 'Thu, 01 Jan 2026 00:00:03 GMT' })] },
      { now: () => at },
    )
    await model.send(REQUEST, {})
    expect(waits).toStrictEqual([3000])
  })

  it('backs off on its own when the provider named no wait', async () => {
    const { model, waits } = adapter({ connectFailures: [overloaded(), overloaded()] })
    await model.send(REQUEST, {})
    // The SDK's schedule, kept: half a second, doubling.
    expect(waits).toStrictEqual([500, 1000])
  })

  it('jitters the backoff downward, never upward', async () => {
    const { model, waits } = adapter({ connectFailures: [overloaded()] }, { random: () => 1 })
    await model.send(REQUEST, {})
    expect(waits).toStrictEqual([375])
  })

  it('gives up after the budget and throws the last failure, still marked retriable', async () => {
    const seen: ModelRetryNotice[] = []
    const { client, model } = adapter({
      connectFailures: [overloaded(), overloaded(), overloaded()],
    })
    const thrown = await model
      .send(REQUEST, { onRetry: (retry) => seen.push(retry) })
      .catch((error: unknown) => error)

    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return
    expect(thrown.code).toBe('overloaded_error')
    expect(thrown.retriable).toBe(true)
    expect(seen.map((retry) => retry.attempt)).toStrictEqual([1, 2])
    expect(client.sent).toHaveLength(3)
  })

  it('honours `maxRetries: 0` by never retrying at all', async () => {
    const seen: ModelRetryNotice[] = []
    const { client, model, waits } = adapter({ connectFailures: [overloaded()] }, { maxRetries: 0 })
    const thrown = await model
      .send(REQUEST, { onRetry: (retry) => seen.push(retry) })
      .catch((error: unknown) => error)

    expect(thrown).toBeInstanceOf(ModelStreamError)
    expect(seen).toHaveLength(0)
    expect(waits).toHaveLength(0)
    expect(client.sent).toHaveLength(1)
  })

  it('never retries a request the provider rejected', async () => {
    const rejected = new APIError(
      400,
      { type: 'invalid_request_error' },
      'bad request',
      undefined,
      'invalid_request_error',
    )
    const { client, model } = adapter({ connectFailures: [rejected] })
    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    expect(client.sent).toHaveLength(1)
  })

  it('never retries once anything has streamed, even on a retriable failure', async () => {
    const seen: ModelRetryNotice[] = []
    const { client, model } = adapter({
      events: [textDelta('half'), textDelta('an answer')],
      breakAfter: 1,
      failure: overloaded(),
    })
    const thrown = await model
      .send(REQUEST, { onRetry: (retry) => seen.push(retry) })
      .catch((error: unknown) => error)

    // Whatever streamed may have reached the user already. A second answer
    // behind it would not be a retry of the same request any more.
    expect(thrown).toBeInstanceOf(ModelStreamError)
    expect(seen).toHaveLength(0)
    expect(client.sent).toHaveLength(1)
  })

  it('counts `message_start` as the stream being established', async () => {
    const start: Anthropic.MessageStreamEvent = { type: 'message_start', message: message() }
    const { client, model } = adapter({
      events: [start, textDelta('x')],
      breakAfter: 1,
      failure: overloaded(),
    })
    const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(ModelStreamError)
    expect(client.sent).toHaveLength(1)
  })

  it('names a timeout, a dropped connection, and an abort for what they are', async () => {
    const cases: [unknown, string, boolean][] = [
      [new APIConnectionTimeoutError(), 'timeout', true],
      [new APIConnectionError({}), 'connection-error', true],
      [new APIUserAbortError(), 'cancelled', false],
    ]
    for (const [failure, code, retriable] of cases) {
      const { model } = adapter({ connectFailures: [failure] }, { maxRetries: 0 })
      // oxlint-disable-next-line eslint/no-await-in-loop
      const thrown = await model.send(REQUEST, {}).catch((error: unknown) => error)
      expect(thrown).toBeInstanceOf(ModelStreamError)
      if (!(thrown instanceof ModelStreamError)) return
      expect(thrown.code).toBe(code)
      expect(thrown.retriable).toBe(retriable)
    }
  })

  it('stops when the caller aborts during the wait', async () => {
    const controller = new AbortController()
    const { model } = adapter(
      { connectFailures: [overloaded(), overloaded()] },
      {
        sleep: () => {
          controller.abort()
          return Promise.resolve()
        },
      },
    )
    const thrown = await model
      .send(REQUEST, { signal: controller.signal })
      .catch((error: unknown) => error)

    expect(thrown).toBeInstanceOf(ModelStreamError)
    if (!(thrown instanceof ModelStreamError)) return
    expect(thrown.code).toBe('cancelled')
    expect(thrown.retriable).toBe(false)
  })
})
