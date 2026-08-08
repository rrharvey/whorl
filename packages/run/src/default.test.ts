import type { MessageNode, MessageRole } from '@rharvey/whorl-conversation'
import { nodeId, type ContentHash, type ContentPart } from '@rharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { DEFAULT_POLICY, secretTombstone } from './default.js'
import type { Deviation } from './events.js'
import { AssemblyError, resolveConfig, type AssemblyInput, type ResolvedConfig } from './policy.js'
import type { Block, SamplingParams } from './render.js'

const SAMPLING: SamplingParams = { maxOutputTokens: 1024 }

const node = (id: string, role: MessageRole, text: string, extra: Partial<MessageNode> = {}) =>
  ({ nodeId: nodeId(id), role, parts: [inlineText(text)], ...extra }) satisfies MessageNode

const input = (
  path: readonly MessageNode[],
  extra: Partial<AssemblyInput> = {},
): AssemblyInput => ({
  path,
  model: 'claude-opus-5',
  providerId: 'anthropic',
  sampling: SAMPLING,
  assembledAt: 1_770_000_000_000,
  ...extra,
})

const config = (over: Partial<Parameters<typeof resolveConfig>[0]> = {}): ResolvedConfig =>
  resolveConfig({ budgetLimit: 1_000_000, ...over })

const said = (blocks: readonly Block[]): string[] =>
  blocks.map((block) => `${block.role}:${block.parts.map((part) => part.text).join('|')}`)

describe('the three regions', () => {
  it('puts the system prompt first, then the transcript', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello'), node('n2', 'assistant', 'hi')]),
      config({ systemPrompt: { text: 'be brief', version: 'sp@3' } }),
    )
    expect(said(decision.blocks)).toStrictEqual(['system:be brief', 'user:hello', 'assistant:hi'])
  })

  it('writes no system block when the host declared no prompt', () => {
    const decision = DEFAULT_POLICY.decide(input([node('n1', 'user', 'hello')]), config())
    expect(said(decision.blocks)).toStrictEqual(['user:hello'])
    expect(decision.recipe.systemPromptVersion).toBeUndefined()
    expect('systemPromptVersion' in decision.recipe).toBe(false)
  })

  it('renders the date from `assembledAt`, never from the wall clock', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { assembledAt: Date.UTC(2026, 7, 8, 23, 30) }),
      config({ includeDate: true }),
    )
    expect(said(decision.blocks)[0]).toBe('system:Current date: 2026-08-08')
  })

  it('refuses an empty path instead of assembling nothing', () => {
    expect(() => DEFAULT_POLICY.decide(input([]), config())).toThrow(AssemblyError)
  })
})

describe('what reaches the provider', () => {
  it('excludes an interrupted node, and records no deviation for it', () => {
    const decision = DEFAULT_POLICY.decide(
      input([
        node('n1', 'user', 'hello'),
        node('n2', 'assistant', 'half an ans', { interrupted: true }),
        node('n3', 'user', 'again'),
      ]),
      config(),
    )
    expect(said(decision.blocks)).toStrictEqual(['user:hello', 'user:again'])
    // The flag is on the node and the policy version is on the record, so
    // replaying the decision needs nothing else written down.
    expect(decision.deviations).toStrictEqual([])
  })

  it('includes it when the host asked for it', () => {
    const path = [
      node('n1', 'user', 'hello'),
      node('n2', 'assistant', 'half', { interrupted: true }),
    ]
    const decision = DEFAULT_POLICY.decide(input(path), config({ includeInterrupted: true }))
    expect(said(decision.blocks)).toStrictEqual(['user:hello', 'assistant:half'])
  })

  it('renders the fixed tombstone where a secret was', () => {
    const secret: ContentPart = {
      kind: 'dropped',
      mediaType: 'text/plain',
      bytes: 41,
      hash: 'hmac-sha256:d1g3st' satisfies ContentHash,
      tags: ['secret'],
    }
    const decision = DEFAULT_POLICY.decide(
      input([{ nodeId: nodeId('n1'), role: 'user', parts: [secret] }]),
      config(),
    )
    expect(said(decision.blocks)).toStrictEqual(['user:[secret removed: text/plain, 41 bytes]'])
    expect(secretTombstone(secret)).toBe('[secret removed: text/plain, 41 bytes]')
  })

  it('carries a reasoning block only when the provider matches', () => {
    const reasoning = { provider: 'anthropic', block: inlineText('thinking', ['internal']) }
    const path = [node('n1', 'user', 'hi'), node('n2', 'assistant', 'answer', { reasoning })]

    const mine = DEFAULT_POLICY.decide(input(path), config())
    expect(mine.blocks.at(-1)?.reasoning).toStrictEqual(reasoning)

    const theirs = DEFAULT_POLICY.decide(input(path, { providerId: 'openai' }), config())
    expect(theirs.blocks.at(-1)?.reasoning).toBeUndefined()
    // Omitting it is not a deviation: the node names its provider and the
    // request names its own.
    expect(theirs.deviations).toStrictEqual([])
  })

  it('fails rather than rendering a ref it cannot resolve', () => {
    const ref: ContentPart = {
      kind: 'ref',
      uri: 'blob://acme/9f86',
      mediaType: 'text/plain',
      bytes: 2048,
      hash: 'sha256:9f86' satisfies ContentHash,
      tags: ['user-content'],
      preview: 'once upon',
    }
    expect(() =>
      DEFAULT_POLICY.decide(
        input([{ nodeId: nodeId('n1'), role: 'user', parts: [ref] }]),
        config(),
      ),
    ).toThrow(/unresolvable|resolver/)
  })
})

describe('the budget', () => {
  // `whorl/chars-4` rounds up, so a 12-byte message costs 3.
  const long = (id: string, role: MessageRole): MessageNode => node(id, role, 'x'.repeat(40))

  it('evicts oldest first and records one deviation for the whole search', () => {
    const path = [
      long('n1', 'user'),
      long('n2', 'assistant'),
      long('n3', 'user'),
      long('n4', 'assistant'),
      long('n5', 'user'),
    ]
    // Each message is 40 bytes, so 10 units each and 50 in total.
    const decision = DEFAULT_POLICY.decide(input(path), config({ budgetLimit: 32, headroom: 0 }))
    expect(said(decision.blocks)).toHaveLength(3)
    expect(decision.deviations).toStrictEqual([
      { kind: 'evicted', nodeIds: [nodeId('n1'), nodeId('n2')], estimatedTokens: 20 },
    ] satisfies Deviation[])
    expect(decision.overBudget).toBe(false)
  })

  it('never evicts the newest user message, and says it is still over', () => {
    const decision = DEFAULT_POLICY.decide(
      input([long('n1', 'user'), long('n2', 'assistant'), long('n3', 'user')]),
      config({ budgetLimit: 4, headroom: 0 }),
    )
    // Truncating it would send the model something the transcript does not
    // contain, so the request goes out oversized and the hard-limit check in
    // the loop is what decides.
    expect(said(decision.blocks)).toHaveLength(1)
    expect(decision.overBudget).toBe(true)
  })

  it('never evicts the system prompt, and charges it against the target', () => {
    const decision = DEFAULT_POLICY.decide(
      input([long('n1', 'user'), long('n2', 'assistant'), long('n3', 'user')]),
      config({
        budgetLimit: 24,
        headroom: 0,
        systemPrompt: { text: 'y'.repeat(40), version: 'sp@1' },
      }),
    )
    expect(decision.blocks[0]?.role).toBe('system')
    expect(said(decision.blocks)).toHaveLength(2)
  })
})

describe('the recipe', () => {
  it('states every field the default fills in', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')]),
      config({ systemPrompt: { text: 'be brief', version: 'sp@3' } }),
    )
    expect(decision.recipe).toStrictEqual({
      headNodeId: nodeId('n1'),
      substitutions: [],
      deviations: [],
      slots: [],
      model: 'claude-opus-5',
      providerId: 'anthropic',
      sampling: SAMPLING,
      assemblyPolicyId: 'whorl/default',
      assemblyPolicyVersion: 1,
      reducerVersion: 'whorl/reducer@1',
      resolverVersions: [],
      budgetEstimatorVersion: 'whorl/chars-4@1',
      placementPolicy: 'substitute',
      slotOrderingVersions: [],
      slotRestatementSteps: 20,
      assembledAt: 1_770_000_000_000,
      contextIntegrity: 'reconstructible',
      systemPromptVersion: 'sp@3',
    })
  })

  it('is pure: two identical calls agree', () => {
    const path = [node('n1', 'user', 'hello'), node('n2', 'assistant', 'hi')]
    expect(DEFAULT_POLICY.decide(input(path), config())).toStrictEqual(
      DEFAULT_POLICY.decide(input(path), config()),
    )
  })
})

describe('replay', () => {
  const path = [
    node('n1', 'user', 'x'.repeat(40)),
    node('n2', 'assistant', 'x'.repeat(40)),
    node('n3', 'user', 'x'.repeat(40)),
    node('n4', 'assistant', 'x'.repeat(40)),
    node('n5', 'user', 'x'.repeat(40)),
  ]

  /**
   * The property the whole decide/render split exists for. If this ever fails,
   * every `renderedHash` in history stops being checkable.
   */
  it('reaches the same blocks from the recorded deviations', () => {
    for (const budgetLimit of [4, 12, 24, 32, 50, 1000]) {
      const settings = config({ budgetLimit, headroom: 0 })
      const decision = DEFAULT_POLICY.decide(input(path), settings)
      expect(DEFAULT_POLICY.replay(input(path), settings, decision.deviations)).toStrictEqual(
        decision.blocks,
      )
    }
  })

  it('runs no estimator, so a different budget changes nothing', () => {
    const decision = DEFAULT_POLICY.decide(input(path), config({ budgetLimit: 24, headroom: 0 }))
    // A reconstructor a year later has the recorded deviations and whatever
    // budget the config happens to say now. Only the deviations may matter.
    expect(
      DEFAULT_POLICY.replay(input(path), config({ budgetLimit: 4 }), decision.deviations),
    ).toStrictEqual(decision.blocks)
  })

  it('reports inputs unavailable on a kind it does not know', () => {
    expect(() =>
      DEFAULT_POLICY.replay(input(path), config(), [{ kind: 'reordered-by-a-newer-build' }]),
    ).toThrow(/unknown-deviation|cannot replay/)
  })
})
