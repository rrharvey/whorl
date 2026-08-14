import type Anthropic from '@anthropic-ai/sdk'
import { APIError } from '@anthropic-ai/sdk'
import { ModelStreamError, type ModelDelta, type ProviderRequest } from '@rharvey/whorl-run'
import { describe, expect, it } from 'vitest'
import { anthropicAdapter, type MessageStreamLike, type MessagesClient } from './adapter.js'
import { anthropicRenderer } from './render.js'

const REQUEST: ProviderRequest = anthropicRenderer.render({
  model: 'claude-opus-5',
  blocks: [{ role: 'user', parts: [{ kind: 'text', text: 'hello' }] }],
  sampling: { maxOutputTokens: 64 },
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
}

interface Fake extends MessagesClient {
  readonly sent: Anthropic.MessageStreamParams[]
}

/** The smallest client that still honours the contract the adapter depends on. */
function fakeClient(script: Script = {}): Fake {
  const sent: Anthropic.MessageStreamParams[] = []
  const events = script.events ?? [textDelta('hi there')]

  return {
    sent,
    messages: {
      stream(params: Anthropic.MessageStreamParams): MessageStreamLike {
        sent.push(params)
        return {
          async *[Symbol.asyncIterator]() {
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

const adapter = (script?: Script, now?: () => number) => {
  const client = fakeClient(script)
  return {
    client,
    model: anthropicAdapter({ client, ...(now === undefined ? {} : { now }) }),
  }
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
    const { model } = adapter({ events: [textDelta('a'), textDelta('b')] }, () => (tick += 10))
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
      ['refusal', 'other'],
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
