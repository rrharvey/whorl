import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import type OpenAI from 'openai'
import { APIConnectionError } from 'openai'
import { nodeId } from '@rharvey/whorl/events'
import { type ModelDelta, type ProviderRequest } from '@rharvey/whorl/run'
import { ModelStreamError } from '@rharvey/whorl/run/advanced'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatCompletionsAdapter, chatUsageOf, type ChatCompletionsClient } from './chat-adapter.js'
import { chatCompletionsRenderer } from './chat-render.js'

const renderer = chatCompletionsRenderer({ providerId: 'notes-host' })

const REQUEST: ProviderRequest = renderer.render({
  model: 'local-model',
  blocks: [{ role: 'user', nodeId: nodeId('n1'), parts: [{ kind: 'text', text: 'hello' }] }],
  modelSettings: { maxOutputTokens: 64 },
  tools: [],
})

type Chunk = Record<string, unknown>

const USAGE = {
  prompt_tokens: 120,
  completion_tokens: 30,
  prompt_tokens_details: { cached_tokens: 100 },
  completion_tokens_details: { reasoning_tokens: 10 },
}

const delta = (fields: Record<string, unknown>, finish: string | null = null): Chunk => ({
  choices: [{ index: 0, delta: fields, finish_reason: finish }],
})

const usageChunk = (usage: unknown = USAGE): Chunk => ({ choices: [], usage })

interface Fake extends ChatCompletionsClient {
  readonly calls: { params: unknown; options: unknown }[]
}

/** A client that plays each script in turn: chunks to yield, or an error to throw at connect. */
function fake(...scripts: readonly (readonly Chunk[] | Error)[]): Fake {
  const calls: { params: unknown; options: unknown }[] = []
  let next = 0
  return {
    calls,
    chat: {
      completions: {
        create(params, options) {
          calls.push({ params, options })
          const script = scripts[next] ?? []
          next += 1
          if (script instanceof Error) return Promise.reject(script)
          const played: readonly Chunk[] = script
          async function* chunks(): AsyncGenerator<Chunk> {
            yield* played
          }
          // Test chunks carry only the fields the adapter reads.
          type Stream = AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          const stream = chunks() as unknown as Stream
          return Promise.resolve(stream)
        },
      },
    },
  }
}

const quiet = { sleep: async () => {}, random: () => 0 }

const adapter = (client: ChatCompletionsClient) =>
  chatCompletionsAdapter({ providerId: 'notes-host', client, ...quiet })

describe('chatUsageOf', () => {
  it('takes cached tokens out of input, because hosts count them inside it', () => {
    expect(chatUsageOf(USAGE)?.normalized).toStrictEqual({
      inputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 100,
      reasoningTokens: 10,
    })
  })

  it("reads DeepSeek's cache hits, and OpenRouter's cache writes", () => {
    expect(
      chatUsageOf({ prompt_tokens: 90, completion_tokens: 5, prompt_cache_hit_tokens: 64 })
        ?.normalized,
    ).toStrictEqual({ inputTokens: 26, outputTokens: 5, cacheReadTokens: 64 })
    expect(
      chatUsageOf({
        prompt_tokens: 90,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 80 },
      })?.normalized,
    ).toStrictEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 80,
    })
  })

  it('keeps the host object as it came', () => {
    expect(chatUsageOf(USAGE)?.provider).toBe(USAGE)
  })
})

describe('chatCompletionsAdapter', () => {
  it('sends the rendered body with stream and usage on, and no SDK retries', async () => {
    const client = fake([delta({ content: 'hi' }, 'stop'), usageChunk()])
    await adapter(client).send(REQUEST, {})
    const sent = client.calls[0]
    expect(sent?.params).toStrictEqual({
      ...JSON.parse(new TextDecoder().decode(REQUEST.body)),
      stream: true,
      stream_options: { include_usage: true },
    })
    expect(sent?.options).toStrictEqual({ maxRetries: 0 })
  })

  it('streams reasoning, text and arguments, and builds calls from their pieces', async () => {
    const deltas: ModelDelta[] = []
    let clock = 100
    const client = fake([
      delta({ role: 'assistant', reasoning: 'they want ' }),
      delta({ reasoning: 'the weather' }),
      delta({ content: 'Checking.' }),
      delta({
        tool_calls: [
          { index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather' } },
        ],
      }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: '"Oslo"}' } }] }),
      delta({}, 'tool_calls'),
      usageChunk(),
    ])
    const response = await chatCompletionsAdapter({
      providerId: 'notes-host',
      client,
      now: () => (clock += 10),
    }).send(REQUEST, { onDelta: (piece) => deltas.push(piece) })

    expect(deltas.map((piece) => piece.kind)).toStrictEqual([
      'reasoning',
      'reasoning',
      'output',
      'tool-arguments',
      'tool-arguments',
    ])
    expect(response.stopReason).toBe('tool-use')
    expect(response.parts).toMatchObject([{ kind: 'inline', data: 'Checking.' }])
    expect(response.toolCalls).toMatchObject([
      { toolCallId: 'call_1', name: 'get_weather', arguments: { data: '{"city":"Oslo"}' } },
    ])
    expect(response.reasoning?.provider).toBe('notes-host')
    expect(response.reasoning?.block).toMatchObject({
      data: JSON.stringify({ field: 'reasoning', text: 'they want the weather' }),
    })
    expect(response.firstTokenAt).toBe(110)
    expect(response.lastTokenAt).toBe(150)
    expect(response.deltaCount).toBe(5)
  })

  it('stores reasoning_content under its own name, so it goes back the same way', async () => {
    const client = fake([
      delta({ reasoning_content: 'hmm', reasoning: null }),
      delta({ content: 'hi' }, 'stop'),
      usageChunk(),
    ])
    const response = await adapter(client).send(REQUEST, {})
    expect(response.reasoning?.block).toMatchObject({
      data: JSON.stringify({ field: 'reasoning_content', text: 'hmm' }),
    })
  })

  it('takes a call sent whole with no index, as some local servers send it', async () => {
    const client = fake([
      delta({
        tool_calls: [
          { id: 'a', type: 'function', function: { name: 'one', arguments: '{}' } },
          { id: 'b', type: 'function', function: { name: 'two', arguments: '{}' } },
        ],
      }),
      delta({}, 'stop'),
      usageChunk(),
    ])
    const response = await adapter(client).send(REQUEST, {})
    expect(response.toolCalls?.map((call) => call.name)).toStrictEqual(['one', 'two'])
    expect(response.stopReason).toBe('tool-use')
  })

  it('reads a refusal as its text, stopped as a refusal', async () => {
    const client = fake([
      delta({ refusal: 'I cannot ' }),
      delta({ refusal: 'help with that.' }, 'stop'),
      usageChunk(),
    ])
    const response = await adapter(client).send(REQUEST, {})
    expect(response.stopReason).toBe('refusal')
    expect(response.parts).toMatchObject([{ data: 'I cannot help with that.' }])
  })

  it('reads a response cut off by its limit as max-tokens', async () => {
    const client = fake([delta({ content: 'Half' }, 'length'), usageChunk()])
    expect((await adapter(client).send(REQUEST, {})).stopReason).toBe('max-tokens')
  })

  it('fails a stream that never reports usage, with what had arrived', async () => {
    const client = fake([delta({ content: 'hi' }, 'stop')])
    const failure = await adapter(client)
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ModelStreamError)
    expect(failure).toMatchObject({ code: 'no-usage', retriable: false })
    expect(failure instanceof ModelStreamError ? failure.partial.parts : []).toHaveLength(1)
  })

  it('fails on an error chunk mid-stream, and does not retry it', async () => {
    const client = fake([
      delta({ content: 'Hal' }),
      { error: { code: 'overloaded', message: 'busy' } },
    ])
    const failure = await adapter(client)
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'overloaded', message: 'busy' })
    expect(client.calls).toHaveLength(1)
  })

  it('retries a dropped connection until the budget runs out', async () => {
    const dropped = new APIConnectionError({ message: 'reset' })
    const client = fake(dropped, dropped, dropped)
    const failure = await adapter(client)
      .send(REQUEST, {})
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'connection-error', retriable: true })
    expect(client.calls).toHaveLength(3)
  })
})

describe('chatCompletionsAdapter with the real SDK', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** A local host that answers one streamed completion and records what it was sent. */
  async function host(): Promise<{
    readonly baseURL: string
    readonly seen: { headers: IncomingHttpHeaders; body: string }[]
    close(): void
  }> {
    const seen: { headers: IncomingHttpHeaders; body: string }[] = []
    const server = createServer((request, response) => {
      const parts: Buffer[] = []
      request.on('data', (part: Buffer) => parts.push(part))
      request.on('end', () => {
        seen.push({ headers: request.headers, body: Buffer.concat(parts).toString() })
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const chunk of [delta({ content: 'hi' }, 'stop'), usageChunk()]) {
          response.write(`data: ${JSON.stringify(chunk)}\n\n`)
        }
        response.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    // A server listening on a TCP port always reports an address object.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { port } = server.address() as AddressInfo
    return { baseURL: `http://127.0.0.1:${String(port)}/v1`, seen, close: () => server.close() }
  }

  it('sends no OpenAI key, organization or project from the environment', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-openai-secret')
    vi.stubEnv('OPENAI_ORG_ID', 'org-secret')
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-secret')
    const local = await host()
    try {
      const response = await chatCompletionsAdapter({
        providerId: 'notes-host',
        baseURL: local.baseURL,
      }).send(REQUEST, {})
      expect(response.parts).toMatchObject([{ data: 'hi' }])
      const [sent] = local.seen
      expect(sent?.headers['authorization']).toBeUndefined()
      expect(sent?.headers['openai-organization']).toBeUndefined()
      expect(sent?.headers['openai-project']).toBeUndefined()
      expect(JSON.parse(sent?.body ?? '{}')).toMatchObject({ model: 'local-model', stream: true })
    } finally {
      local.close()
    }
  })

  it("sends the host's own key when given one", async () => {
    const local = await host()
    try {
      await chatCompletionsAdapter({
        providerId: 'notes-host',
        baseURL: local.baseURL,
        apiKey: 'host-key',
      }).send(REQUEST, {})
      expect(local.seen[0]?.headers['authorization']).toBe('Bearer host-key')
    } finally {
      local.close()
    }
  })
})
