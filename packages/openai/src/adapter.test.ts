import type OpenAI from 'openai'
import { APIConnectionError, APIError } from 'openai'
import { type ModelDelta, type ModelRetryNotice, type ProviderRequest } from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'
import { describe, expect, it } from 'vitest'
import { openaiAdapter, usageOf, type ResponsesClient } from './adapter.js'
import { openaiRenderer } from './render.js'

const REQUEST: ProviderRequest = openaiRenderer.render({
  model: 'gpt-6.2-sol',
  blocks: [{ role: 'user', parts: [{ kind: 'text', text: 'hello' }] }],
  modelSettings: { maxOutputTokens: 64 },
  tools: [],
})

/** Usage the way the API reports it on GPT-5.6 and later. */
const USAGE = {
  input_tokens: 2681,
  input_tokens_details: { cached_tokens: 2620, cache_write_tokens: 58 },
  output_tokens: 40,
  output_tokens_details: { reasoning_tokens: 12 },
  total_tokens: 2721,
}

type Event = Record<string, unknown> & { readonly type: string }

const finished = (
  output: readonly Record<string, unknown>[],
  over: Record<string, unknown> = {},
): Event => ({
  type: 'response.completed',
  response: { status: 'completed', output, usage: USAGE, ...over },
})

const message = (text: string, over: Record<string, unknown> = {}) => ({
  type: 'message',
  id: 'msg_1',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }],
  ...over,
})

const functionCall = {
  type: 'function_call',
  id: 'fc_1',
  call_id: 'call_1',
  name: 'get_weather',
  arguments: '{"city":"Oslo"}',
  status: 'completed',
}

const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' }

interface Fake extends ResponsesClient {
  readonly calls: { params: unknown; options: unknown }[]
}

/** A client that plays each script in turn: events to yield, or an error to throw at connect. */
function fake(...scripts: readonly (readonly Event[] | Error)[]): Fake {
  const calls: { params: unknown; options: unknown }[] = []
  let next = 0
  return {
    calls,
    responses: {
      create(params, options) {
        calls.push({ params, options })
        const script = scripts[next] ?? []
        next += 1
        if (script instanceof Error) return Promise.reject(script)
        const played: readonly Event[] = script
        async function* events(): AsyncGenerator<Event> {
          yield* played
        }
        // Test events carry only the fields the adapter reads.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const stream = events() as unknown as AsyncIterable<OpenAI.Responses.ResponseStreamEvent>
        return Promise.resolve(stream)
      },
    },
  }
}

const quiet = { sleep: async () => {}, random: () => 0 }

describe('usageOf', () => {
  it('takes cache reads and writes out of input, because OpenAI counts them inside it', () => {
    expect(usageOf(USAGE)?.normalized).toStrictEqual({
      inputTokens: 3,
      outputTokens: 40,
      cacheReadTokens: 2620,
      cacheWriteTokens: 58,
      reasoningTokens: 12,
    })
  })

  it('takes out reads alone on a model that reports no writes', () => {
    expect(
      usageOf({
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 64 },
        output_tokens: 5,
        output_tokens_details: { reasoning_tokens: 0 },
      })?.normalized,
    ).toStrictEqual({ inputTokens: 36, outputTokens: 5, cacheReadTokens: 64, reasoningTokens: 0 })
  })

  it('keeps the provider object as it came', () => {
    expect(usageOf(USAGE)?.provider).toBe(USAGE)
  })
})

describe('openaiAdapter', () => {
  it('sends the rendered body with stream on, and no SDK retries', async () => {
    const client = fake([finished([message('hi')])])
    await openaiAdapter({ client }).send(REQUEST, {})
    const sent = client.calls[0]
    expect(sent?.params).toStrictEqual({
      ...JSON.parse(new TextDecoder().decode(REQUEST.body)),
      stream: true,
    })
    expect(sent?.options).toStrictEqual({ maxRetries: 0 })
  })

  it('streams text and argument deltas, and stamps their timing', async () => {
    const deltas: ModelDelta[] = []
    let clock = 100
    const client = fake([
      { type: 'response.output_item.added', item: { ...functionCall, arguments: '' } },
      { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'Checking ' },
      { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"city":' },
      { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"Oslo"}' },
      finished([message('Checking '), functionCall]),
    ])
    const response = await openaiAdapter({ client, now: () => (clock += 10) }).send(REQUEST, {
      onDelta: (delta) => deltas.push(delta),
    })
    expect(deltas).toStrictEqual([
      { kind: 'output', text: 'Checking ' },
      { kind: 'tool-arguments', text: '{"city":', toolCallId: 'call_1' },
      { kind: 'tool-arguments', text: '"Oslo"}', toolCallId: 'call_1' },
    ])
    expect(response.firstTokenAt).toBe(110)
    expect(response.lastTokenAt).toBe(130)
    expect(response.deltaCount).toBe(3)
    expect(response.stopReason).toBe('tool-use')
    expect(response.toolCalls?.[0]?.toolCallId).toBe('call_1')
  })

  it('stores the item list with text and arguments taken out, when it holds reasoning', async () => {
    const client = fake([
      finished([reasoning, message('Checking.', { phase: 'commentary' }), functionCall]),
    ])
    const response = await openaiAdapter({ client }).send(REQUEST, {})
    expect(response.reasoning?.provider).toBe('openai')
    const block = response.reasoning?.block
    expect(block?.kind === 'inline' ? JSON.parse(block.data) : undefined).toStrictEqual({
      items: [
        reasoning,
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          phase: 'commentary',
        },
        {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call_1',
          name: 'get_weather',
          status: 'completed',
        },
      ],
    })
    expect(response.parts).toHaveLength(1)
  })

  it('stores nothing when the list holds no reasoning and no phase', async () => {
    const response = await openaiAdapter({ client: fake([finished([message('hi')])]) }).send(
      REQUEST,
      {},
    )
    expect(response.reasoning).toBeUndefined()
    expect(response.stopReason).toBe('end')
  })

  it('reads a message that holds a refusal block as a refusal, keeping its words', async () => {
    const refusal = {
      type: 'message',
      id: 'msg_r',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
    }
    const response = await openaiAdapter({ client: fake([finished([refusal])]) }).send(REQUEST, {})
    expect(response.stopReason).toBe('refusal')
    expect(response.parts[0]).toMatchObject({ data: 'I cannot help with that.' })
  })

  it('reads a response cut off by its output ceiling as max-tokens', async () => {
    const client = fake([
      {
        type: 'response.incomplete',
        response: {
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [reasoning],
          usage: USAGE,
        },
      },
    ])
    const response = await openaiAdapter({ client }).send(REQUEST, {})
    expect(response.stopReason).toBe('max-tokens')
    expect(response.parts).toStrictEqual([])
  })

  it('fails a response the API ended as failed, with its code and the partial output', async () => {
    const client = fake([
      { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'Hal' },
      {
        type: 'response.failed',
        response: {
          status: 'failed',
          error: { code: 'server_error', message: 'broke' },
          output: [],
        },
      },
    ])
    const failure = await openaiAdapter({ client, ...quiet })
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ModelStreamError)
    expect(failure).toMatchObject({ code: 'server_error', message: 'broke' })
    expect(failure instanceof ModelStreamError ? failure.partial.parts : []).toHaveLength(1)
    expect(client.calls).toHaveLength(1)
  })

  it('retries a rate limit before the stream starts, and reports the wait', async () => {
    const limited = APIError.generate(
      429,
      { error: { message: 'slow down', type: 'requests', code: 'rate_limit_exceeded' } },
      'slow down',
      new Headers({ 'retry-after-ms': '250' }),
    )
    const retries: ModelRetryNotice[] = []
    const client = fake(limited, [finished([message('hi')])])
    const response = await openaiAdapter({ client, ...quiet }).send(REQUEST, {
      onRetry: (retry) => retries.push(retry),
    })
    expect(response.stopReason).toBe('end')
    expect(retries).toStrictEqual([
      {
        attempt: 1,
        code: 'rate_limit_exceeded',
        message: expect.stringContaining('slow down'),
        status: 429,
        retryAfterMs: 250,
        delayMs: 250,
      },
    ])
  })

  it('does not retry a setting the model refuses, so the API says why at once', async () => {
    const refused = APIError.generate(
      400,
      {
        error: {
          message: "Unsupported parameter: 'temperature' is not supported with this model.",
          type: 'invalid_request_error',
          code: 'unsupported_parameter',
        },
      },
      undefined,
      new Headers(),
    )
    const client = fake(refused, [finished([message('hi')])])
    const failure = await openaiAdapter({ client, ...quiet })
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'unsupported_parameter', retriable: false })
    expect(failure instanceof Error ? failure.message : '').toContain('temperature')
    expect(client.calls).toHaveLength(1)
  })

  it('retries a dropped connection until the budget runs out', async () => {
    const dropped = new APIConnectionError({ message: 'reset' })
    const client = fake(dropped, dropped, dropped)
    const failure = await openaiAdapter({ client, ...quiet })
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'connection-error', retriable: true })
    expect(client.calls).toHaveLength(3)
  })
})
