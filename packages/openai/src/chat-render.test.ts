import type { ProviderReasoning } from '@rharvey/whorl/conversation'
import { nodeId, toolCallId } from '@rharvey/whorl/events'
import {
  inlineText,
  renderedHash,
  type Block,
  type RenderedMedia,
  type RenderInput,
} from '@rharvey/whorl/run'
import { describe, expect, it } from 'vitest'
import {
  CHAT_JSON_OBJECT_RENDERER_VERSION,
  CHAT_RENDERER_VERSION,
  chatCompletionsRenderer,
} from './chat-render.js'

const renderer = chatCompletionsRenderer({ providerId: 'ollama' })

const text = (role: Block['role'], id: string, ...lines: string[]): Block => ({
  role,
  parts: lines.map((line) => ({ kind: 'text', text: line })),
  nodeId: nodeId(id),
})

const system = (...lines: string[]): Block => ({
  role: 'system',
  parts: lines.map((line) => ({ kind: 'text', text: line })),
})

const input = (blocks: readonly Block[], over: Partial<RenderInput> = {}): RenderInput => ({
  model: 'qwen3.5:9b',
  blocks,
  modelSettings: { maxOutputTokens: 1024 },
  tools: [],
  ...over,
})

const decode = (rendered: RenderInput): Record<string, unknown> => {
  const request = renderer.render(rendered)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>
}

const messages = (body: Record<string, unknown>): readonly Record<string, unknown>[] =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  body['messages'] as readonly Record<string, unknown>[]

const call = (id: string, args = '{"city":"Oslo"}') => ({
  kind: 'tool-call' as const,
  toolCallId: toolCallId(id),
  name: 'get_weather',
  arguments: args,
})

const result = (id: string, content: string) => ({
  kind: 'tool-result' as const,
  toolCallId: toolCallId(id),
  content,
  isError: false,
})

const thought = (field: string, words: string): ProviderReasoning => ({
  provider: 'ollama',
  block: inlineText(JSON.stringify({ field, text: words }), ['internal']),
})

describe('chatCompletionsRenderer', () => {
  it('joins the system region into one system message, first', () => {
    const body = decode(input([system('be brief', 'be kind'), text('user', 'n1', 'hi')]))
    expect(messages(body)).toEqual([
      { role: 'system', content: 'be brief\n\nbe kind' },
      { role: 'user', content: 'hi' },
    ])
  })

  it('sends several user texts as a list, so nothing joins them', () => {
    const body = decode(input([text('user', 'n1', 'one', 'two')]))
    expect(messages(body)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'one' },
          { type: 'text', text: 'two' },
        ],
      },
    ])
  })

  it('puts calls on the assistant message and each result in a tool message', () => {
    const body = decode(
      input([
        text('user', 'n1', 'weather?'),
        { role: 'assistant', nodeId: nodeId('n2'), parts: [call('call_1')] },
        {
          role: 'tool',
          nodeId: nodeId('n3'),
          parts: [result('call_1', '4 C'), { kind: 'text', text: 'and?' }],
        },
      ]),
    )
    expect(messages(body).slice(1)).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Oslo"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '4 C' },
      { role: 'user', content: 'and?' },
    ])
  })

  it('sends reasoning back under the field it came in', () => {
    for (const field of ['reasoning', 'reasoning_content']) {
      const body = decode(
        input([
          text('user', 'n1', 'hi'),
          {
            role: 'assistant',
            nodeId: nodeId('n2'),
            parts: [{ kind: 'text', text: 'hello' }],
            reasoning: thought(field, 'they said hi'),
          },
        ]),
      )
      expect(messages(body)[1]).toEqual({
        role: 'assistant',
        content: 'hello',
        [field]: 'they said hi',
      })
    }
  })

  it('maps the step settings onto the fields every host shares', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: {
          maxOutputTokens: 200,
          stopSequences: ['END'],
          effort: 'low',
          temperature: 0.2,
          topP: 0.9,
        },
        tools: [
          { name: 'get_weather', description: 'Weather', inputSchema: { type: 'object' } },
          { name: 'save', description: 'Save', inputSchema: { type: 'object' }, strict: true },
        ],
        toolChoice: { kind: 'any', disableParallelToolUse: true },
      }),
    )
    expect(body).toMatchObject({
      max_tokens: 200,
      stop: ['END'],
      tools: [
        {
          type: 'function',
          function: { name: 'get_weather', description: 'Weather', parameters: { type: 'object' } },
        },
        {
          type: 'function',
          function: {
            name: 'save',
            description: 'Save',
            parameters: { type: 'object' },
            strict: true,
          },
        },
      ],
      tool_choice: 'required',
      parallel_tool_calls: false,
      reasoning_effort: 'low',
      temperature: 0.2,
      top_p: 0.9,
    })
  })

  it('sends thinking off as effort none, and no cache field for a marked block', () => {
    const body = decode(
      input([{ ...text('user', 'n1', 'hi'), cacheBreakpoint: true }], {
        modelSettings: { maxOutputTokens: 64, thinking: 'off' },
      }),
    )
    expect(body).toEqual({
      model: 'qwen3.5:9b',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 64,
      reasoning_effort: 'none',
    })
  })

  it('names a forced tool in the nested form', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        tools: [{ name: 'get_weather', description: 'Weather', inputSchema: { type: 'object' } }],
        toolChoice: { kind: 'tool', name: 'get_weather' },
      }),
    )
    expect(body['tool_choice']).toEqual({ type: 'function', function: { name: 'get_weather' } })
  })

  it('asks for a strict json_schema reply when the step has a schema', () => {
    const schema = { type: 'object', properties: { label: { type: 'string' } } }
    const body = decode(input([text('user', 'n1', 'classify')], { replySchema: schema }))
    expect(body['response_format']).toEqual({
      type: 'json_schema',
      json_schema: { name: 'reply', schema, strict: true },
    })
    expect(decode(input([text('user', 'n1', 'hi')]))).not.toHaveProperty('response_format')
  })

  it('asks only for JSON in json-object mode, under a version of its own', () => {
    const plain = chatCompletionsRenderer({ providerId: 'deepseek', replyFormat: 'json-object' })
    expect(plain.version).toBe(CHAT_JSON_OBJECT_RENDERER_VERSION)
    const request = plain.render(
      input([text('user', 'n1', 'classify')], { replySchema: { type: 'object' } }),
    )
    expect(request.rendererVersion).toBe(CHAT_JSON_OBJECT_RENDERER_VERSION)
    const body: unknown = JSON.parse(new TextDecoder().decode(request.body))
    expect(body).toMatchObject({ response_format: { type: 'json_object' } })
  })

  it('writes the host name and refuses a request with no model', () => {
    const request = renderer.render(input([text('user', 'n1', 'hi')]))
    expect(request.providerId).toBe('ollama')
    expect(request.rendererVersion).toBe(CHAT_RENDERER_VERSION)
    expect(() => renderer.render(input([text('user', 'n1', 'hi')], { model: '' }))).toThrow(
      /name a model/,
    )
    expect(() => chatCompletionsRenderer({ providerId: '' })).toThrow(/providerId/)
  })

  /**
   * The pin. A change that moves this hash must bump `CHAT_RENDERER_VERSION`
   * in the same commit, or old steps stop matching their record.
   */
  it('renders a fixed input to fixed bytes', () => {
    const request = renderer.render(
      input(
        [
          system('be brief'),
          text('user', 'n1', 'weather?'),
          {
            role: 'assistant',
            nodeId: nodeId('n2'),
            parts: [call('call_1')],
            reasoning: thought('reasoning', 'look it up'),
          },
          { role: 'tool', nodeId: nodeId('n3'), parts: [result('call_1', '4 C')] },
        ],
        {
          modelSettings: { maxOutputTokens: 512, effort: 'low' },
          tools: [{ name: 'get_weather', description: 'Weather', inputSchema: { type: 'object' } }],
          toolChoice: { kind: 'auto' },
        },
      ),
    )
    expect(renderedHash(request.body)).toBe(
      'sha256:e045afffbbbf9ec8436936daf941712dcae5506e84a0bb6046d6e7f97f7c55ae',
    )
  })
})

const media = (mediaType: string, name?: string): RenderedMedia => ({
  kind: 'media',
  mediaType,
  ...(name === undefined ? {} : { name }),
  data: 'AAEC',
  bytes: 3,
})
const asked = (...parts: Block['parts']): Block => ({ role: 'user', parts, nodeId: nodeId('n1') })

describe('images and files', () => {
  it('sends an image as an `image_url` part, which turns the content into a list', () => {
    const body = decode(input([asked({ kind: 'text', text: 'what is this?' }, media('image/gif'))]))
    expect(messages(body)).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image_url', image_url: { url: 'data:image/gif;base64,AAEC' } },
        ],
      },
    ])
  })

  it('sends a PDF as a `file` part with its name', () => {
    const body = decode(input([asked(media('application/pdf', 'report.pdf'))]))
    expect(messages(body)).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'file',
            file: { filename: 'report.pdf', file_data: 'data:application/pdf;base64,AAEC' },
          },
        ],
      },
    ])
  })

  it('keeps a lone text as a plain string', () => {
    const body = decode(input([asked({ kind: 'text', text: 'hello' })]))
    expect(messages(body)).toStrictEqual([{ role: 'user', content: 'hello' }])
  })

  it('refuses a file type the format cannot take, before any call', () => {
    expect(() => decode(input([asked(media('application/zip', 'a.zip'))]))).toThrow(
      expect.objectContaining({ code: 'unsupported-media' }),
    )
  })
})

const answered = (id: string, content: string, files?: readonly RenderedMedia[]): Block => ({
  role: 'tool',
  nodeId: nodeId(`r-${id}`),
  parts: [
    {
      kind: 'tool-result',
      toolCallId: toolCallId(id),
      content,
      isError: false,
      ...(files === undefined ? {} : { media: files }),
    },
  ],
})

describe('files in a tool result', () => {
  it('sends them in a user message after the last tool message, naming the call', () => {
    const body = decode(
      input([
        answered('c1', 'Here is the chart.', [
          media('image/png'),
          media('application/pdf', 'week.pdf'),
        ]),
        answered('c2', 'sunny'),
      ]),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'tool', tool_call_id: 'c1', content: 'Here is the chart.' },
      { role: 'tool', tool_call_id: 'c2', content: 'sunny' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Files returned by tool call c1:' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } },
          {
            type: 'file',
            file: { filename: 'week.pdf', file_data: 'data:application/pdf;base64,AAEC' },
          },
        ],
      },
    ])
  })

  it('sends the files before the next message that is not a tool result', () => {
    const body = decode(
      input([
        answered('c1', 'chart', [media('image/png')]),
        asked({ kind: 'text', text: 'thanks' }),
      ]),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'tool', tool_call_id: 'c1', content: 'chart' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Files returned by tool call c1:' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } },
        ],
      },
      { role: 'user', content: 'thanks' },
    ])
  })

  it('refuses a file type the format cannot take', () => {
    expect(() => decode(input([answered('c1', 'x', [media('text/html', 'a.html')])]))).toThrow(
      expect.objectContaining({ code: 'unsupported-media' }),
    )
  })
})

const optionsFor = (providerId: string, options: Record<string, unknown>) => ({
  modelSettings: { maxOutputTokens: 64, providerOptions: { [providerId]: options } },
})

describe('provider options', () => {
  it("are read under the host's own provider id", () => {
    const blocks = [text('user', 'n1', 'hi')]
    expect(decode(input(blocks, optionsFor('ollama', { seed: 7 })))['seed']).toBe(7)
    expect(decode(input(blocks, optionsFor('openai', { seed: 7 })))).not.toHaveProperty('seed')
  })

  it.each([
    [{ reasoning_effort: 'high' }, 'reasoning_effort'],
    [{ reasoning: { effort: 'high' } }, 'reasoning.effort'],
    [{ max_completion_tokens: 5 }, 'max_completion_tokens'],
    [{ transforms: ['middle-out'] }, 'transforms'],
  ])('refuse %j', (options, field) => {
    expect(() => decode(input([text('user', 'n1', 'hi')], optionsFor('ollama', options)))).toThrow(
      `providerOptions.ollama sets ${field}`,
    )
  })

  it('sends minimal effort as it is', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 64, effort: 'minimal' },
      }),
    )
    expect(body['reasoning_effort']).toBe('minimal')
  })
})
