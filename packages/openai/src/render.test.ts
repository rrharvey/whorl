import type { ProviderReasoning } from '@rharvey/whorl/conversation'
import { nodeId, toolCallId } from '@rharvey/whorl/events'
import {
  inlineText,
  renderedHash,
  type Block,
  type RenderedMedia,
  type RenderInput,
} from '@rharvey/whorl/run'
import { markData } from '@rharvey/whorl/run/advanced'
import { describe, expect, it } from 'vitest'
import { openaiRenderer, RENDERER_VERSION, takesCacheMarks } from './render.js'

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
  model: 'gpt-6.2-sol',
  blocks,
  modelSettings: { maxOutputTokens: 1024 },
  tools: [],
  ...over,
})

const decode = (rendered: RenderInput): Record<string, unknown> => {
  const request = openaiRenderer.render(rendered)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>
}

const items = (body: Record<string, unknown>): readonly Record<string, unknown>[] =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  body['input'] as readonly Record<string, unknown>[]

/** The item list the adapter stores for a response that reasoned, said something, then called. */
const stored = (...list: readonly Record<string, unknown>[]): ProviderReasoning => ({
  provider: 'openai',
  block: inlineText(JSON.stringify({ items: list }), ['internal']),
})

const reasoningItem = (id: string) => ({
  type: 'reasoning',
  id,
  summary: [],
  encrypted_content: `enc_${id}`,
})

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

describe('the request body', () => {
  it('sends the system prompt as the first developer message, and never stores', () => {
    const body = decode(input([system('be brief', 'be kind'), text('user', 'n1', 'hello')]))
    expect(body['store']).toBe(false)
    expect(body['instructions']).toBeUndefined()
    expect(items(body)).toStrictEqual([
      {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: 'be brief\n\nbe kind' }],
      },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] },
    ])
  })

  it('keeps consecutive blocks with the same role apart, because items need no alternation', () => {
    const body = decode(input([text('user', 'n1', 'one'), text('user', 'n2', 'two')]))
    expect(items(body)).toHaveLength(2)
  })

  it('sends a call and its result as items of their own, with the arguments as text', () => {
    const body = decode(
      input([
        text('user', 'n1', 'weather?'),
        { role: 'assistant', nodeId: nodeId('n2'), parts: [call('call_1', '{"city": "Oslo"}')] },
        { role: 'tool', nodeId: nodeId('n3'), parts: [result('call_1', '4 C')] },
      ]),
    )
    expect(items(body).slice(1)).toStrictEqual([
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'get_weather',
        arguments: '{"city": "Oslo"}',
      },
      {
        type: 'function_call_output',
        call_id: 'call_1',
        output: [{ type: 'input_text', text: '4 C' }],
      },
    ])
  })

  it('sends a failed result as its text alone, because the API has no error flag', () => {
    const body = decode(
      input([
        {
          role: 'tool',
          nodeId: nodeId('n3'),
          parts: [{ ...result('call_1', 'boom'), isError: true }],
        },
      ]),
    )
    expect(items(body)[0]).toStrictEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: [{ type: 'input_text', text: 'boom' }],
    })
  })

  it('sends slot data as the text the policy wrapped', () => {
    const wrapped = markData('notes', 'buy milk', 'external')
    const body = decode(
      input([
        {
          role: 'user',
          parts: [{ kind: 'data', source: 'notes', trust: 'external', text: wrapped }],
        },
      ]),
    )
    expect(items(body)[0]).toStrictEqual({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: wrapped }],
    })
  })

  it('writes strict on every tool, false included', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        tools: [
          { name: 'a', description: 'A', inputSchema: { type: 'object' } },
          { name: 'b', description: 'B', inputSchema: { type: 'object' }, strict: true },
        ],
      }),
    )
    expect(body['tools']).toStrictEqual([
      {
        type: 'function',
        name: 'a',
        description: 'A',
        parameters: { type: 'object' },
        strict: false,
      },
      {
        type: 'function',
        name: 'b',
        description: 'B',
        parameters: { type: 'object' },
        strict: true,
      },
    ])
  })

  it('names each tool choice the way the API does', () => {
    const choice = (toolChoice: RenderInput['toolChoice']) =>
      decode(input([text('user', 'n1', 'hi')], toolChoice === undefined ? {} : { toolChoice }))
    expect(choice(undefined)['tool_choice']).toBeUndefined()
    expect(choice({ kind: 'auto' })['tool_choice']).toBe('auto')
    expect(choice({ kind: 'any' })['tool_choice']).toBe('required')
    expect(choice({ kind: 'none' })['tool_choice']).toBe('none')
    expect(choice({ kind: 'tool', name: 'a' })['tool_choice']).toStrictEqual({
      type: 'function',
      name: 'a',
    })
    expect(choice({ kind: 'any' })['parallel_tool_calls']).toBeUndefined()
    expect(choice({ kind: 'any', disableParallelToolUse: true })['parallel_tool_calls']).toBe(false)
  })

  it('maps effort across, and thinking off to effort none', () => {
    const at = (modelSettings: RenderInput['modelSettings']) =>
      decode(input([text('user', 'n1', 'hi')], { modelSettings }))['reasoning']
    expect(at({ maxOutputTokens: 10 })).toBeUndefined()
    expect(at({ maxOutputTokens: 10, effort: 'xhigh' })).toStrictEqual({ effort: 'xhigh' })
    expect(at({ maxOutputTokens: 10, effort: 'high', thinking: 'off' })).toStrictEqual({
      effort: 'none',
    })
  })

  it('sends a reply schema as a strict json_schema text format named reply', () => {
    const replySchema = {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    }
    expect(decode(input([text('user', 'n1', 'hi')], { replySchema }))['text']).toStrictEqual({
      format: { type: 'json_schema', name: 'reply', schema: replySchema, strict: true },
    })
    expect('text' in decode(input([text('user', 'n1', 'hi')]))).toBe(false)
  })

  it('keeps reasoning on when a step forces a call, because the API allows it', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        toolChoice: { kind: 'any' },
        modelSettings: { maxOutputTokens: 10, effort: 'low' },
      }),
    )
    expect(body['reasoning']).toStrictEqual({ effort: 'low' })
  })

  it('sends temperature and top_p only when set, and lets the model refuse them', () => {
    const plain = decode(input([text('user', 'n1', 'hi')]))
    expect(plain['temperature']).toBeUndefined()
    const set = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 10, temperature: 0.2, topP: 0.9 },
      }),
    )
    expect(set['temperature']).toBe(0.2)
    expect(set['top_p']).toBe(0.9)
  })

  it('refuses stop sequences, which the Responses API has no field for', () => {
    expect(() =>
      openaiRenderer.render(
        input([text('user', 'n1', 'hi')], {
          modelSettings: { maxOutputTokens: 10, stopSequences: ['x'] },
        }),
      ),
    ).toThrow(/no stop sequences/)
  })
})

describe('cache marks', () => {
  const marked: Block[] = [
    { ...system('be brief'), cacheBreakpoint: true },
    text('user', 'n1', 'weather?'),
    { role: 'assistant', nodeId: nodeId('n2'), parts: [call('call_1')] },
    { role: 'tool', nodeId: nodeId('n3'), parts: [result('call_1', '4 C')], cacheBreakpoint: true },
  ]

  it('marks the last content block of each marked block, and asks for explicit mode', () => {
    const body = decode(input(marked))
    expect(body['prompt_cache_options']).toStrictEqual({ mode: 'explicit' })
    const list = items(body)
    expect(list[0]).toStrictEqual({
      type: 'message',
      role: 'developer',
      content: [
        { type: 'input_text', text: 'be brief', prompt_cache_breakpoint: { mode: 'explicit' } },
      ],
    })
    expect(list[3]).toStrictEqual({
      type: 'function_call_output',
      call_id: 'call_1',
      output: [{ type: 'input_text', text: '4 C', prompt_cache_breakpoint: { mode: 'explicit' } }],
    })
  })

  it('leaves marks and the mode out on GPT-5.5 and earlier, which refuse them', () => {
    const body = decode(input(marked, { model: 'gpt-5.5' }))
    expect(body['prompt_cache_options']).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('prompt_cache_breakpoint')
  })

  it('knows which models take marks from the id alone', () => {
    for (const model of [
      'gpt-5',
      'gpt-5-mini',
      'gpt-5.1',
      'gpt-5.4-nano',
      'gpt-5.5-pro',
      'gpt-4.1',
      'o3',
      'openai/gpt-5.5',
    ]) {
      expect([model, takesCacheMarks(model)]).toStrictEqual([model, false])
    }
    for (const model of ['gpt-5.6-sol', 'gpt-6-astra', 'gpt-6.2-sol', 'openai/gpt-6.2-astra']) {
      expect([model, takesCacheMarks(model)]).toStrictEqual([model, true])
    }
  })
})

/** An assistant block that said one thing, made these calls, and stored this item list. */
const answer = (reasoning: ProviderReasoning, ...calls: ReturnType<typeof call>[]): Block => ({
  role: 'assistant',
  nodeId: nodeId('n2'),
  parts: [{ kind: 'text', text: 'Checking Oslo.' }, ...calls],
  reasoning,
})

describe('reasoning items', () => {
  it('go back in the order the response gave them, with text and arguments from the node', () => {
    const body = decode(
      input([
        text('user', 'n1', 'weather?'),
        answer(
          stored(
            reasoningItem('rs_1'),
            {
              type: 'message',
              id: 'msg_1',
              role: 'assistant',
              status: 'completed',
              phase: 'commentary',
            },
            reasoningItem('rs_2'),
            {
              type: 'function_call',
              id: 'fc_1',
              call_id: 'call_1',
              name: 'get_weather',
              status: 'completed',
            },
          ),
          call('call_1'),
        ),
      ]),
    )
    expect(items(body).slice(1)).toStrictEqual([
      reasoningItem('rs_1'),
      {
        type: 'message',
        id: 'msg_1',
        role: 'assistant',
        status: 'completed',
        phase: 'commentary',
        content: [{ type: 'output_text', text: 'Checking Oslo.' }],
      },
      reasoningItem('rs_2'),
      {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_1',
        name: 'get_weather',
        status: 'completed',
        arguments: '{"city":"Oslo"}',
      },
    ])
  })

  it('drop a reasoning item whose call the policy dropped, because the API refuses one alone', () => {
    const body = decode(
      input([
        text('user', 'n1', 'weather?'),
        answer(
          stored(
            { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed' },
            reasoningItem('rs_2'),
            {
              type: 'function_call',
              id: 'fc_1',
              call_id: 'call_1',
              name: 'get_weather',
              status: 'completed',
            },
          ),
        ),
      ]),
    )
    expect(
      items(body)
        .slice(1)
        .map((item) => item['type']),
    ).toStrictEqual(['message'])
  })

  it('are absent on a block with none stored, which goes out in the plain order', () => {
    const body = decode(
      input([
        text('user', 'n1', 'weather?'),
        {
          role: 'assistant',
          nodeId: nodeId('n2'),
          parts: [{ kind: 'text', text: 'Hi.' }, call('call_1')],
        },
      ]),
    )
    expect(items(body).slice(1)).toStrictEqual([
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hi.' }] },
      {
        type: 'function_call',
        call_id: 'call_1',
        name: 'get_weather',
        arguments: '{"city":"Oslo"}',
      },
    ])
  })

  it('must be stored as JSON with an item list', () => {
    const broken: ProviderReasoning = { provider: 'openai', block: inlineText('{}', ['internal']) }
    expect(() => openaiRenderer.render(input([text('user', 'n1', 'hi'), answer(broken)]))).toThrow(
      /items/,
    )
  })
})

describe('the renderer version', () => {
  it('is stamped on every request', () => {
    const request = openaiRenderer.render(input([text('user', 'n1', 'hi')]))
    expect(request.rendererVersion).toBe(RENDERER_VERSION)
    expect(request.providerId).toBe('openai')
  })

  it('falls back to the default model when the caller names none', () => {
    expect(openaiRenderer.render(input([text('user', 'n1', 'hi')], { model: '' })).model).toBe(
      'gpt-6.2-sol',
    )
  })

  /**
   * The pin. `renderedHash` on every historical `context.assembled` is only
   * worth something if the same input renders the same bytes forever. A change
   * that moves this hash must bump `RENDERER_VERSION` in the same commit.
   */
  it('renders a fixed input to fixed bytes', () => {
    const request = openaiRenderer.render(
      input(
        [
          { ...system('be brief'), cacheBreakpoint: true },
          text('user', 'n1', 'weather?'),
          { role: 'assistant', nodeId: nodeId('n2'), parts: [call('call_1')] },
          {
            role: 'tool',
            nodeId: nodeId('n3'),
            parts: [result('call_1', '4 C')],
            cacheBreakpoint: true,
          },
        ],
        {
          modelSettings: { maxOutputTokens: 512, effort: 'low' },
          tools: [{ name: 'get_weather', description: 'Weather', inputSchema: { type: 'object' } }],
          toolChoice: { kind: 'auto' },
        },
      ),
    )
    expect(renderedHash(request.body)).toBe(
      'sha256:9f5385ddfaaf24225618425710e793c5668bd3780d73c6ef643334f708fbd06a',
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
  it('sends an image as an `input_image` data URL in the same message as the text', () => {
    const body = decode(input([asked({ kind: 'text', text: 'what is this?' }, media('image/png'))]))
    expect(items(body)).toStrictEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: 'what is this?' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAEC', detail: 'auto' },
        ],
      },
    ])
  })

  it('sends any other file as an `input_file` with its name', () => {
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    const body = decode(
      input([asked(media('application/pdf', 'report.pdf'), media(docx, 'a.docx'))]),
    )
    expect(items(body)).toStrictEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_file',
            filename: 'report.pdf',
            file_data: 'data:application/pdf;base64,AAEC',
          },
          { type: 'input_file', filename: 'a.docx', file_data: `data:${docx};base64,AAEC` },
        ],
      },
    ])
  })

  it('names a PDF that arrived with no name', () => {
    const body = decode(input([asked(media('application/pdf'))]))
    expect(JSON.stringify(items(body))).toContain('"filename":"file.pdf"')
  })

  it('puts the cache mark on the media when it ends the marked block', () => {
    const body = decode(input([{ ...asked(media('image/jpeg')), cacheBreakpoint: true }]))
    expect(items(body)).toStrictEqual([
      {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_image',
            image_url: 'data:image/jpeg;base64,AAEC',
            detail: 'auto',
            prompt_cache_breakpoint: { mode: 'explicit' },
          },
        ],
      },
    ])
  })

  it('refuses an image type `input_image` cannot take, before any call', () => {
    expect(() => decode(input([asked(media('image/svg+xml'))]))).toThrow(
      expect.objectContaining({ code: 'unsupported-media' }),
    )
  })
})

const answered = (content: string, ...files: RenderedMedia[]): Block => ({
  role: 'tool',
  nodeId: nodeId('n3'),
  parts: [
    { kind: 'tool-result', toolCallId: toolCallId('c1'), content, isError: false, media: files },
  ],
})

describe('files in a tool result', () => {
  it('sends the text and then each file in the function_call_output', () => {
    const body = decode(
      input([
        answered('Here is the chart.', media('image/png'), media('application/pdf', 'week.pdf')),
      ]),
    )
    expect(body['input']).toStrictEqual([
      {
        type: 'function_call_output',
        call_id: 'c1',
        output: [
          { type: 'input_text', text: 'Here is the chart.' },
          { type: 'input_image', image_url: 'data:image/png;base64,AAEC', detail: 'auto' },
          {
            type: 'input_file',
            filename: 'week.pdf',
            file_data: 'data:application/pdf;base64,AAEC',
          },
        ],
      },
    ])
  })

  it('sends no empty text block when the tool returned only files', () => {
    const body = decode(input([answered('', media('image/png'))]))
    expect(body['input']).toStrictEqual([
      {
        type: 'function_call_output',
        call_id: 'c1',
        output: [{ type: 'input_image', image_url: 'data:image/png;base64,AAEC', detail: 'auto' }],
      },
    ])
  })
})

describe('provider options', () => {
  const at = (options: Record<string, unknown>, over: Partial<RenderInput> = {}) =>
    decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 64, effort: 'low', providerOptions: { openai: options } },
        ...over,
      }),
    )

  it('sit beside what Whorl wrote in the same object', () => {
    const body = at(
      {
        text: { verbosity: 'low' },
        reasoning: { summary: 'auto' },
        prompt_cache_options: { ttl: '30m' },
      },
      { replySchema: { type: 'object' } },
    )
    expect(body['text']).toMatchObject({ format: { name: 'reply' }, verbosity: 'low' })
    expect(body['reasoning']).toStrictEqual({ effort: 'low', summary: 'auto' })
    expect(body['prompt_cache_options']).toStrictEqual({ mode: 'explicit', ttl: '30m' })
  })

  it.each([
    [{ store: true }, 'store'],
    [{ previous_response_id: 'resp_1' }, 'previous_response_id'],
    [{ reasoning: { effort: 'high' } }, 'reasoning.effort'],
    [{ text: { format: { type: 'text' } } }, 'text.format'],
  ])('refuse %j', (options, field) => {
    expect(() => at(options)).toThrow(`providerOptions.openai sets ${field}`)
  })
})
