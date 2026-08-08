import type { ProviderReasoning } from '@rharvey/whorl-conversation'
import { nodeId } from '@rharvey/whorl-events'
import { inlineText, renderedHash, type Block, type RenderInput } from '@rharvey/whorl-run'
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

const input = (blocks: readonly Block[], over: Partial<RenderInput> = {}): RenderInput => ({
  model: 'claude-opus-5',
  blocks,
  sampling: { maxOutputTokens: 1024 },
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
    // This is the shape `default-assembly-policy.md` cites for putting the slot
    // block in the system region rather than after the transcript.
    expect(body['system']).toBe('be brief')
    expect(body['messages']).toStrictEqual([
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
    ])
  })

  it('leaves `system` out entirely when the policy produced none', () => {
    const body = decode(input([text('user', 'n1', 'hello')]))
    expect('system' in body).toBe(false)
  })

  it('joins several system blocks with a blank line', () => {
    const body = decode(input([system('be brief'), system('Current date: 2026-08-08')]))
    expect(body['system']).toBe('be brief\n\nCurrent date: 2026-08-08')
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
      input([text('user', 'n1', 'hi')], { sampling: { maxOutputTokens: 64, effort: 'xhigh' } }),
    )
    expect(withEffort['output_config']).toStrictEqual({ effort: 'xhigh' })
  })

  it('sends no sampling knobs unless the caller set one', () => {
    // The current models reject `temperature` and `top_p` outright, so a
    // default here would break every request to say nothing.
    const body = decode(input([text('user', 'n1', 'hi')]))
    expect('temperature' in body).toBe(false)
    expect('top_p' in body).toBe(false)
    expect('stop_sequences' in body).toBe(false)

    const tuned = decode(
      input([text('user', 'n1', 'hi')], {
        sampling: { maxOutputTokens: 64, temperature: 0.2, topP: 0.9, stopSequences: ['STOP'] },
      }),
    )
    expect(tuned['temperature']).toBe(0.2)
    expect(tuned['top_p']).toBe(0.9)
    expect(tuned['stop_sequences']).toStrictEqual(['STOP'])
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
      { sampling: { maxOutputTokens: 1024, effort: 'high' } },
    )
    const request = anthropicRenderer.render(fixed)

    expect(new TextDecoder().decode(request.body)).toBe(
      '{"model":"claude-opus-5","max_tokens":1024,"system":"You are terse.",' +
        '"messages":[{"role":"user","content":[{"type":"text","text":"What is 2 + 2?"}]},' +
        '{"role":"assistant","content":[{"type":"text","text":"4"}]},' +
        '{"role":"user","content":[{"type":"text","text":"And 3 + 3?"}]}],' +
        '"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}}',
    )
    expect(renderedHash(request.body)).toBe(
      'sha256:4a935de6679177d412bfc72368ad12524ccd53770a391646fbfc2e89a71c354b',
    )
  })
})
