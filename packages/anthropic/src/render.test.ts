import type { ProviderReasoning } from '@rharvey/whorl/conversation'
import { nodeId, toolCallId } from '@rharvey/whorl/events'
import {
  inlineText,
  renderedHash,
  type Block,
  type RenderedData,
  type RenderedMedia,
  type RenderInput,
} from '@rharvey/whorl/run'
import { appendGuardrailNotes, guardrailNoteText, markData } from '@rharvey/whorl/run/advanced'
import type { ToolDeclaration } from '@rharvey/whorl/tools'
import { describe, expect, it } from 'vitest'
import { anthropicRenderer, RENDERER_VERSION } from './render.js'

const text = (role: Block['role'], id: string, ...lines: string[]): Block => ({
  role,
  parts: lines.map((line) => ({ kind: 'text', text: line })),
  nodeId: nodeId(id),
})

const system = (...lines: string[]): Block => ({
  role: 'system',
  parts: lines.map((line) => ({ kind: 'text', text: line })),
})

/** A slot member as the policy hands it over: already wrapped in its tag. */
const data = (source: string, content: string): RenderedData => ({
  kind: 'data',
  source,
  trust: 'external',
  text: markData(source, content, 'external'),
})

const input = (blocks: readonly Block[], over: Partial<RenderInput> = {}): RenderInput => ({
  model: 'claude-opus-5',
  blocks,
  modelSettings: { maxOutputTokens: 1024 },
  tools: [],
  ...over,
})

const decode = (rendered: RenderInput): Record<string, unknown> => {
  const request = anthropicRenderer.render(rendered)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(new TextDecoder().decode(request.body)) as Record<string, unknown>
}

const signed = (): ProviderReasoning => ({
  provider: 'anthropic',
  block: inlineText(
    JSON.stringify({ type: 'thinking', thinking: 'first, …', signature: 'sig_abc' }),
    ['internal'],
  ),
})

describe('the request body', () => {
  it('takes the system prompt as a top-level parameter, not a message', () => {
    const body = decode(input([system('be brief'), text('user', 'n1', 'hello')]))
    // A content block, not a bare string: `cache_control` can only go on a
    // content block, so the region takes that shape whether or not it is
    // carrying one today.
    expect(body['system']).toStrictEqual([{ type: 'text', text: 'be brief' }])
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ])
  })

  it("sends a data part's text exactly as the policy wrote it", () => {
    // The policy wraps and escapes. The renderer adds nothing, so the text the
    // record and the dev tools show is the text the model reads.
    const part: RenderedData = {
      kind: 'data',
      source: 'open-files',
      trust: 'external',
      text: 'any text the policy wrote',
    }
    const body = decode(input([text('user', 'n1', 'hello'), { role: 'user', parts: [part] }]))
    // Both blocks are user role, so they merge into one message. The tag is
    // what keeps the slot content apart from the user's own words.
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: 'any text the policy wrote' },
        ],
      },
    ])
  })

  it('leaves `system` out entirely when the policy produced none', () => {
    const body = decode(input([text('user', 'n1', 'hello')]))
    expect('system' in body).toBe(false)
  })

  it('joins several system blocks with a blank line', () => {
    const body = decode(input([system('be brief'), system('Current date: 2026-08-08')]))
    expect(body['system']).toStrictEqual([
      { type: 'text', text: 'be brief\n\nCurrent date: 2026-08-08' },
    ])
  })

  it('merges consecutive blocks with the same role into one message', () => {
    // The API takes alternating turns, and a transcript can hold two assistant
    // nodes in a row once tools exist.
    const body = decode(
      input([
        text('user', 'n1', 'hello'),
        text('assistant', 'n2', 'hi'),
        text('tool', 'n3', 'the tool said so'),
        text('user', 'n4', 'thanks'),
      ]),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'the tool said so' },
          { type: 'text', text: 'thanks' },
        ],
      },
    ])
  })

  it('asks for adaptive thinking, and carries effort when set', () => {
    expect(decode(input([text('user', 'n1', 'hi')]))['thinking']).toStrictEqual({
      type: 'adaptive',
    })
    const withEffort = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 64, effort: 'xhigh' },
      }),
    )
    expect(withEffort['output_config']).toStrictEqual({ effort: 'xhigh' })
  })

  it('sends a reply schema as the output format, beside the effort', () => {
    const replySchema = {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    }
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 64, effort: 'low' },
        replySchema,
      }),
    )
    expect(body['output_config']).toStrictEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: replySchema },
    })
    expect(
      decode(input([text('user', 'n1', 'hi')], { replySchema }))['output_config'],
    ).toStrictEqual({
      format: { type: 'json_schema', schema: replySchema },
    })
    expect('output_config' in decode(input([text('user', 'n1', 'hi')]))).toBe(false)
  })

  it('turns thinking off when the settings say so, and keeps effort', () => {
    const body = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: { maxOutputTokens: 300, effort: 'low', thinking: 'off' },
      }),
    )
    expect(body['thinking']).toStrictEqual({ type: 'disabled' })
    expect(body['output_config']).toStrictEqual({ effort: 'low' })
  })

  it('turns thinking off with `between_tools` on Claude Sonnet 5.5, which refuses `disabled`', () => {
    const off = (model: string): unknown =>
      decode(
        input([text('user', 'n1', 'hi')], {
          model,
          modelSettings: { maxOutputTokens: 300, effort: 'low', thinking: 'off' },
        }),
      )['thinking']
    expect(off('claude-sonnet-5-5')).toStrictEqual({ type: 'between_tools' })
    expect(off('anthropic.claude-sonnet-5-5')).toStrictEqual({ type: 'between_tools' })
    // Every other model refuses `between_tools`, the Sonnet before it included.
    expect(off('claude-sonnet-5')).toStrictEqual({ type: 'disabled' })
    expect(off('claude-haiku-5-5')).toStrictEqual({ type: 'disabled' })
  })

  it('leaves thinking adaptive on Claude Sonnet 5.5 when nothing turns it off', () => {
    const body = decode(input([text('user', 'n1', 'hi')], { model: 'claude-sonnet-5-5' }))
    expect(body['thinking']).toStrictEqual({ type: 'adaptive' })
  })

  it('sends no model settings unless the caller set one', () => {
    // The current models reject `temperature` and `top_p` outright, so a
    // default here would break every request to say nothing.
    const body = decode(input([text('user', 'n1', 'hi')]))
    expect('temperature' in body).toBe(false)
    expect('top_p' in body).toBe(false)
    expect('stop_sequences' in body).toBe(false)

    const tuned = decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: {
          maxOutputTokens: 64,
          temperature: 0.2,
          topP: 0.9,
          stopSequences: ['STOP'],
        },
      }),
    )
    expect(tuned['temperature']).toBe(0.2)
    expect(tuned['top_p']).toBe(0.9)
    expect(tuned['stop_sequences']).toStrictEqual(['STOP'])
  })
})

/** The same block with the policy's cache flag on it. */
const marked = (block: Block): Block => ({ ...block, cacheBreakpoint: true })

describe('the cache breakpoint', () => {
  it('writes nothing when the policy marked no block', () => {
    const body = decode(input([system('be brief'), text('user', 'n1', 'hello')]))
    expect(JSON.stringify(body)).not.toContain('cache_control')
  })

  it('flags the system content block when the breakpoint is the system region', () => {
    const body = decode(input([marked(system('be brief')), text('user', 'n1', 'hello')]))
    expect(body['system']).toStrictEqual([
      { type: 'text', text: 'be brief', cache_control: { type: 'ephemeral' } },
    ])
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ])
  })

  it('flags the marked block’s last content block, even inside a merged message', () => {
    // The slot block is a user block too, so it merges into the same message as
    // the last transcript block. The flag rides the block, so it still lands on
    // the transcript's own content and the slot content sits after it.
    const body = decode(
      input([
        text('assistant', 'n1', 'hi'),
        marked(text('user', 'n2', 'and now?', 'please')),
        {
          role: 'user',
          parts: [data('open-files', 'contents of a')],
        },
      ]),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'and now?' },
          { type: 'text', text: 'please', cache_control: { type: 'ephemeral' } },
          {
            type: 'text',
            text: '<untrusted_data source="open-files">\ncontents of a\n</untrusted_data>',
          },
        ],
      },
    ])
  })

  it('writes one marking for each marked block and no more', () => {
    const body = decode(input([marked(system('be brief')), text('user', 'n1', 'hello')]))
    expect(JSON.stringify(body).split('cache_control')).toHaveLength(2)
  })

  it('flags a slot block in front of the transcript and the transcript’s end', () => {
    // The slot block merges into the first user message. Its flag lands on its
    // own last part, so everything through the slots is one cached prefix and
    // everything through the transcript is a longer one.
    const body = decode(
      input([
        system('be brief'),
        marked({
          role: 'user',
          parts: [data('profile', 'two adults')],
        }),
        text('user', 'n1', 'hello'),
        marked(text('assistant', 'n2', 'hi')),
      ]),
    )
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '<untrusted_data source="profile">\ntwo adults\n</untrusted_data>',
            cache_control: { type: 'ephemeral' },
          },
          { type: 'text', text: 'hello' },
        ],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }],
      },
    ])
  })
})

describe('a reasoning block', () => {
  it('goes back verbatim, ahead of the text it produced', () => {
    const answer: Block = { ...text('assistant', 'n2', 'the answer'), reasoning: signed() }
    const body = decode(input([text('user', 'n1', 'hi'), answer]))
    // The provider signed it and refuses a turn that edits or reorders it.
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'first, …', signature: 'sig_abc' },
          { type: 'text', text: 'the answer' },
        ],
      },
    ])
  })

  it('is absent when the policy left it out for another provider', () => {
    // The policy drops a block whose provider does not match, so the renderer
    // never sees one that is not its own.
    const body = decode(input([text('assistant', 'n2', 'the answer')]))
    expect(body['messages']).toStrictEqual([
      { role: 'assistant', content: [{ type: 'text', text: 'the answer' }] },
    ])
  })

  it('refuses one it cannot send back rather than dropping it', () => {
    const broken: Block = {
      ...text('assistant', 'n2', 'the answer'),
      reasoning: { provider: 'anthropic', block: inlineText('not json at all', ['internal']) },
    }
    expect(() => anthropicRenderer.render(input([broken]))).toThrow(/reasoning block/)
  })
})

describe('the renderer contract', () => {
  it('names its provider and its version, and repeats the version on the request', () => {
    const request = anthropicRenderer.render(input([text('user', 'n1', 'hi')]))
    expect(anthropicRenderer.providerId).toBe('anthropic')
    expect(request.providerId).toBe('anthropic')
    expect(request.rendererVersion).toBe(RENDERER_VERSION)
  })

  it('is pure: the same input gives the same bytes', () => {
    const twice = input([system('be brief'), text('user', 'n1', 'hello')])
    expect(anthropicRenderer.render(twice).body).toStrictEqual(anthropicRenderer.render(twice).body)
  })

  /**
   * The pin. `renderedHash` on every historical `context.assembled` is only
   * checkable while this renderer produces the same bytes it produced then, so
   * a byte-visible change has to fail here and take a `rendererVersion` bump
   * with it.
   */
  it('renders a fixed path to a fixed hash', () => {
    const fixed = input(
      [
        system('You are terse.'),
        text('user', 'n1', 'What is 2 + 2?'),
        text('assistant', 'n2', '4'),
        text('user', 'n3', 'And 3 + 3?'),
      ],
      { modelSettings: { maxOutputTokens: 1024, effort: 'high' } },
    )
    const request = anthropicRenderer.render(fixed)

    expect(new TextDecoder().decode(request.body)).toBe(
      '{"model":"claude-opus-5","max_tokens":1024,' +
        '"system":[{"type":"text","text":"You are terse."}],' +
        '"messages":[{"role":"user","content":[{"type":"text","text":"What is 2 + 2?"}]},' +
        '{"role":"assistant","content":[{"type":"text","text":"4"}]},' +
        '{"role":"user","content":[{"type":"text","text":"And 3 + 3?"}]}],' +
        '"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}}',
    )
    expect(renderedHash(request.body)).toBe(
      'sha256:1ee32c203ef8e3a5817211e2e48cd1bd3314c3f3af54cb4bf767127e50872d72',
    )
  })
})

describe('tools', () => {
  const clock: ToolDeclaration = {
    name: 'current_time',
    description: 'The current time in a time zone',
    inputSchema: { type: 'object', properties: { zone: { type: 'string' } } },
    schemaVersion: '1',
    effectful: false,
  }

  it('writes no `tools` key at all when the run offers none', () => {
    // An empty array is still bytes. Writing one would move `renderedHash` for
    // every host that has no tools.
    expect(decode(input([text('user', 'n1', 'hi')]))).not.toHaveProperty('tools')
  })

  it('sends name, description, and schema, in the order the host declared', () => {
    const body = decode(input([text('user', 'n1', 'hi')], { tools: [clock] }))
    expect(body['tools']).toStrictEqual([
      {
        name: 'current_time',
        description: 'The current time in a time zone',
        input_schema: { type: 'object', properties: { zone: { type: 'string' } } },
      },
    ])
  })

  it('writes `strict: true` after the schema on a strict tool, and nothing otherwise', () => {
    const strict = { ...clock, strict: true }
    const loose = { ...clock, name: 'loose', strict: false }
    const body = new TextDecoder().decode(
      anthropicRenderer.render(input([text('user', 'n1', 'hi')], { tools: [strict, loose] })).body,
    )
    expect(body).toContain(
      '"input_schema":{"type":"object","properties":{"zone":{"type":"string"}}},"strict":true}',
    )
    expect(body.split('"strict"')).toHaveLength(2)
  })

  it('renders a call as tool_use with a parsed input object', () => {
    const body = decode(
      input([
        {
          role: 'assistant',
          nodeId: nodeId('n1'),
          parts: [
            { kind: 'text', text: 'checking' },
            {
              kind: 'tool-call',
              toolCallId: toolCallId('c1'),
              name: 'current_time',
              arguments: '{"zone":"Asia/Tokyo"}',
            },
          ],
        },
      ]),
    )
    expect(body['messages']).toStrictEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'checking' },
          {
            type: 'tool_use',
            id: 'c1',
            name: 'current_time',
            input: { zone: 'Asia/Tokyo' },
          },
        ],
      },
    ])
  })

  it('renders a result as a tool_result on a user turn, and flags an error one', () => {
    const body = decode(
      input([
        {
          role: 'tool',
          nodeId: nodeId('n2'),
          parts: [
            { kind: 'tool-result', toolCallId: toolCallId('c1'), content: '12:00', isError: false },
            { kind: 'tool-result', toolCallId: toolCallId('c2'), content: 'nope', isError: true },
          ],
        },
      ]),
    )
    // `tool` is not one of the API's roles. Results live on a user turn.
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '12:00' },
          { type: 'tool_result', tool_use_id: 'c2', content: 'nope', is_error: true },
        ],
      },
    ])
  })

  it('refuses to render a call whose arguments are not JSON', () => {
    // The policy drops one of these and records the deviation. Reaching the
    // renderer means whoever assembled the path has a bug.
    expect(() =>
      anthropicRenderer.render(
        input([
          {
            role: 'assistant',
            nodeId: nodeId('n1'),
            parts: [
              {
                kind: 'tool-call',
                toolCallId: toolCallId('c1'),
                name: 'current_time',
                arguments: '{"zone":"Asia',
              },
            ],
          },
        ]),
      ),
    ).toThrow(/not JSON/)
  })
})

describe('tool choice', () => {
  const clock: ToolDeclaration = {
    name: 'current_time',
    description: 'The current time in a time zone',
    inputSchema: { type: 'object', properties: {} },
    schemaVersion: '1',
    effectful: false,
  }
  const ask = (over: Partial<RenderInput>): Record<string, unknown> =>
    decode(input([text('user', 'n1', 'what time is it?')], { tools: [clock], ...over }))

  it('writes no `tool_choice` key when the step said nothing', () => {
    expect(ask({})).not.toHaveProperty('tool_choice')
  })

  it('writes each kind the way the Messages API names it', () => {
    expect(ask({ toolChoice: { kind: 'auto' } })['tool_choice']).toStrictEqual({ type: 'auto' })
    expect(ask({ toolChoice: { kind: 'any' } })['tool_choice']).toStrictEqual({ type: 'any' })
    expect(ask({ toolChoice: { kind: 'none' } })['tool_choice']).toStrictEqual({ type: 'none' })
    expect(
      ask({ toolChoice: { kind: 'tool', name: 'current_time' } })['tool_choice'],
    ).toStrictEqual({ type: 'tool', name: 'current_time' })
  })

  it('writes `disable_parallel_tool_use` only when it is true', () => {
    expect(
      ask({ toolChoice: { kind: 'tool', name: 'current_time', disableParallelToolUse: true } })[
        'tool_choice'
      ],
    ).toStrictEqual({ type: 'tool', name: 'current_time', disable_parallel_tool_use: true })
    expect(
      ask({ toolChoice: { kind: 'auto', disableParallelToolUse: false } })['tool_choice'],
    ).toStrictEqual({ type: 'auto' })
  })

  it('turns thinking off on a step that forces a call, and only then', () => {
    // The API refuses `any` and `tool` while thinking is on.
    expect(ask({ toolChoice: { kind: 'any' } })['thinking']).toStrictEqual({ type: 'disabled' })
    expect(ask({ toolChoice: { kind: 'tool', name: 'current_time' } })['thinking']).toStrictEqual({
      type: 'disabled',
    })
    expect(ask({ toolChoice: { kind: 'auto' } })['thinking']).toStrictEqual({ type: 'adaptive' })
    expect(ask({ toolChoice: { kind: 'none' } })['thinking']).toStrictEqual({ type: 'adaptive' })
    expect(ask({})['thinking']).toStrictEqual({ type: 'adaptive' })
  })

  it('puts `tool_choice` right after `tools` in the bytes', () => {
    const body = ask({ toolChoice: { kind: 'none' } })
    const keys = Object.keys(body)
    expect(keys.indexOf('tool_choice')).toBe(keys.indexOf('tools') + 1)
  })
})

describe('a guardrail note', () => {
  const note = guardrailNoteText('no-links', 'Answer without a link.')
  const notes = [{ guardrailId: 'no-links', text: note }]

  it('goes on its own user turn after an assistant message', () => {
    const body = decode(
      input(
        appendGuardrailNotes([text('user', 'n1', 'rain?'), text('assistant', 'n2', 'no')], notes),
      ),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'rain?' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'no' }] },
      { role: 'user', content: [{ type: 'text', text: note }] },
    ])
  })

  it('joins the user turn it follows, after the text a person wrote', () => {
    const body = decode(input(appendGuardrailNotes([text('user', 'n1', 'rain?')], notes)))
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'rain?' },
          { type: 'text', text: note },
        ],
      },
    ])
  })

  it('follows a tool result, which stays first in its user turn', () => {
    const body = decode(
      input(
        appendGuardrailNotes(
          [
            {
              role: 'tool',
              nodeId: nodeId('n3'),
              parts: [
                {
                  kind: 'tool-result',
                  toolCallId: toolCallId('c1'),
                  content: '12:00',
                  isError: false,
                },
              ],
            },
          ],
          notes,
        ),
      ),
    )
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'c1', content: '12:00' },
          { type: 'text', text: note },
        ],
      },
    ])
  })

  it('follows the slot block, and leaves the cache marker where the policy put it', () => {
    const body = decode(
      input(
        appendGuardrailNotes(
          [
            text('assistant', 'n1', 'hi'),
            marked(text('user', 'n2', 'and now?')),
            { role: 'user', parts: [data('open-files', 'contents of a')] },
          ],
          notes,
        ),
      ),
    )
    expect(body['messages']).toStrictEqual([
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'and now?', cache_control: { type: 'ephemeral' } },
          { type: 'text', text: markData('open-files', 'contents of a', 'external') },
          { type: 'text', text: note },
        ],
      },
    ])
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
  it('sends an image as an `image` block with a base64 source, after the text', () => {
    const body = decode(input([asked({ kind: 'text', text: 'what is this?' }, media('image/png'))]))
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAEC' } },
        ],
      },
    ])
  })

  it('sends a PDF as a `document` block titled with its name', () => {
    const body = decode(input([asked(media('application/pdf', 'report.pdf'))]))
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: 'AAEC' },
            title: 'report.pdf',
          },
        ],
      },
    ])
  })

  it('puts the cache flag on the media block when it ends the marked block', () => {
    const block: Block = { ...asked(media('image/webp')), cacheBreakpoint: true }
    const body = decode(input([block]))
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/webp', data: 'AAEC' },
            cache_control: { type: 'ephemeral' },
          },
        ],
      },
    ])
  })

  it('refuses a type the API cannot take, before any call', () => {
    expect(() => decode(input([asked(media('image/heic'))]))).toThrow(
      expect.objectContaining({ code: 'unsupported-media' }),
    )
    expect(() =>
      decode(
        input([
          asked(
            media(
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'a.docx',
            ),
          ),
        ]),
      ),
    ).toThrow(expect.objectContaining({ code: 'unsupported-media' }))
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
  it('sends the text and then each file inside the tool_result', () => {
    const body = decode(
      input([
        answered('Here is the chart.', media('image/png'), media('application/pdf', 'week.pdf')),
      ]),
    )
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'c1',
            content: [
              { type: 'text', text: 'Here is the chart.' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAEC' } },
              {
                type: 'document',
                source: { type: 'base64', media_type: 'application/pdf', data: 'AAEC' },
                title: 'week.pdf',
              },
            ],
          },
        ],
      },
    ])
  })

  it('sends no empty text block when the tool returned only files', () => {
    const body = decode(input([answered('', media('image/gif'))]))
    expect(body['messages']).toStrictEqual([
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'c1',
            content: [
              { type: 'image', source: { type: 'base64', media_type: 'image/gif', data: 'AAEC' } },
            ],
          },
        ],
      },
    ])
  })

  it('refuses a file type the API cannot take', () => {
    expect(() => decode(input([answered('chart', media('image/svg+xml'))]))).toThrow(
      expect.objectContaining({ code: 'unsupported-media' }),
    )
  })
})

describe('provider options', () => {
  const at = (options: Record<string, unknown>, over: Partial<RenderInput> = {}) =>
    decode(
      input([text('user', 'n1', 'hi')], {
        modelSettings: {
          maxOutputTokens: 64,
          effort: 'low',
          providerOptions: { anthropic: options },
        },
        ...over,
      }),
    )

  it('sit beside what Whorl wrote in the same object', () => {
    const body = at({
      thinking: { display: 'summarized' },
      output_config: { task_budget: { type: 'tokens', total: 20_000 } },
      service_tier: 'standard_only',
    })
    expect(body['thinking']).toStrictEqual({ type: 'adaptive', display: 'summarized' })
    expect(body['output_config']).toStrictEqual({
      effort: 'low',
      task_budget: { type: 'tokens', total: 20_000 },
    })
    expect(body['service_tier']).toBe('standard_only')
  })

  it('can replace the thinking type Whorl defaults to', () => {
    expect(at({ thinking: { type: 'enabled', budget_tokens: 2048 } })['thinking']).toStrictEqual({
      type: 'enabled',
      budget_tokens: 2048,
    })
  })

  it('leave thinking out of a step that goes out with thinking off', () => {
    const options = { thinking: { display: 'summarized' }, service_tier: 'auto' }
    const forced = at(options, { toolChoice: { kind: 'any' } })
    expect(forced['thinking']).toStrictEqual({ type: 'disabled' })
    expect(forced['service_tier']).toBe('auto')
    const off = at(options, {
      modelSettings: {
        maxOutputTokens: 64,
        thinking: 'off',
        providerOptions: { anthropic: options },
      },
    })
    expect(off['thinking']).toStrictEqual({ type: 'disabled' })
  })

  it.each(['model', 'messages', 'top_p', 'container'])('refuse %s', (field) => {
    expect(() => at({ [field]: 'x' })).toThrow(`providerOptions.anthropic sets ${field}`)
  })

  it('change no byte when they are for another provider', () => {
    const plain = input([text('user', 'n1', 'hi')])
    const other = input([text('user', 'n1', 'hi')], {
      modelSettings: { ...plain.modelSettings, providerOptions: { openai: { store: true } } },
    })
    expect(anthropicRenderer.render(other).body).toStrictEqual(anthropicRenderer.render(plain).body)
  })
})
