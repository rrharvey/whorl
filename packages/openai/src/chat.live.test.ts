/**
 * A real tool call, sent and answered, against a real Chat Completions host.
 *
 * `pnpm test:live` runs this. It reaches whichever host these name:
 *
 * - `WHORL_CHAT_BASE_URL`, such as `http://localhost:11434/v1` for Ollama.
 *   Defaults to OpenAI's.
 * - `WHORL_CHAT_MODEL`. Defaults to `gpt-4.1-mini`, which calls tools on
 *   OpenAI's Chat Completions.
 * - `WHORL_CHAT_API_KEY`. On OpenAI's host, `OPENAI_API_KEY` is used instead
 *   when this is not set.
 *
 * With no base URL and no OpenAI key, this skips.
 */

import { nodeId } from '@rharvey/whorl/events'
import type { Block, RenderInput } from '@rharvey/whorl/run'
import { describe, expect, it } from 'vitest'
import { chatCompletionsProvider } from './provider.js'

const OPENAI = 'https://api.openai.com/v1'
const BASE_URL = process.env['WHORL_CHAT_BASE_URL'] ?? OPENAI
const MODEL = process.env['WHORL_CHAT_MODEL'] ?? 'gpt-4.1-mini'
const KEY =
  process.env['WHORL_CHAT_API_KEY'] ??
  (BASE_URL === OPENAI ? process.env['OPENAI_API_KEY'] : undefined)
const REACHABLE = BASE_URL !== OPENAI || KEY !== undefined

describe.skipIf(!REACHABLE)('a tool call on a Chat Completions host', () => {
  it('asks for the call, takes the result, and answers', async () => {
    const provider = chatCompletionsProvider({
      providerId: 'live-host',
      baseURL: BASE_URL,
      ...(KEY === undefined ? {} : { apiKey: KEY }),
    })
    const tools = [
      {
        name: 'get_weather',
        description: 'The weather in a city.',
        inputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
          additionalProperties: false,
        },
      },
    ]
    const first: Block[] = [
      { role: 'system', parts: [{ kind: 'text', text: 'You answer weather questions.' }] },
      {
        role: 'user',
        nodeId: nodeId('n1'),
        parts: [{ kind: 'text', text: 'What is the weather in Oslo? Use the tool.' }],
      },
    ]
    const step = (blocks: readonly Block[]): RenderInput => ({
      model: MODEL,
      blocks,
      modelSettings: { maxOutputTokens: 1000 },
      tools,
    })

    const asked = await provider.adapter.send(provider.renderer.render(step(first)), {})
    expect(asked.stopReason).toBe('tool-use')
    const call = asked.toolCalls?.[0]
    if (call === undefined) throw new Error('the model asked for no call')
    expect(call.name).toBe('get_weather')

    const second: Block[] = [
      ...first,
      {
        role: 'assistant',
        nodeId: nodeId('n2'),
        parts: [
          ...asked.parts.map((part) => ({
            kind: 'text' as const,
            text: part.kind === 'inline' ? part.data : '',
          })),
          {
            kind: 'tool-call',
            toolCallId: call.toolCallId,
            name: call.name,
            arguments: call.arguments.kind === 'inline' ? call.arguments.data : '{}',
          },
        ],
        ...(asked.reasoning === undefined ? {} : { reasoning: asked.reasoning }),
      },
      {
        role: 'tool',
        nodeId: nodeId('n3'),
        parts: [
          {
            kind: 'tool-result',
            toolCallId: call.toolCallId,
            content: '4 C and rain.',
            isError: false,
          },
        ],
      },
    ]
    const answered = await provider.adapter.send(provider.renderer.render(step(second)), {})
    expect(answered.stopReason).toBe('end')
    expect(answered.parts.length).toBeGreaterThan(0)
    expect(answered.usage.normalized.inputTokens).toBeGreaterThan(0)
    expect(answered.usage.normalized.outputTokens).toBeGreaterThan(0)
  })

  it('holds a reply to a JSON Schema', async () => {
    const provider = chatCompletionsProvider({
      providerId: 'live-host',
      baseURL: BASE_URL,
      ...(KEY === undefined ? {} : { apiKey: KEY }),
    })
    const schema = {
      type: 'object',
      properties: { city: { type: 'string' }, country: { type: 'string' } },
      required: ['city', 'country'],
      additionalProperties: false,
    }
    const reply = await provider.adapter.send(
      provider.renderer.render({
        model: MODEL,
        blocks: [
          {
            role: 'user',
            nodeId: nodeId('n1'),
            parts: [{ kind: 'text', text: 'Name the capital of Norway.' }],
          },
        ],
        modelSettings: { maxOutputTokens: 200 },
        tools: [],
        replySchema: schema,
      }),
      {},
    )
    expect(reply.stopReason).toBe('end')
    const said = reply.parts.map((part) => (part.kind === 'inline' ? part.data : '')).join('')
    expect(JSON.parse(said)).toMatchObject({
      city: expect.any(String),
      country: expect.any(String),
    })
  })
})
