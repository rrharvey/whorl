import type { MessageNode, MessageRole, ToolCall } from '@rharvey/whorl-conversation'
import { nodeId, toolCallId, type ContentHash, type ContentPart } from '@rharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import type { ReadOnlyTool } from '@rharvey/whorl-tools'
import {
  DEFAULT_POLICY,
  secretTombstone,
  slotsHash,
  systemPromptHash,
  toolsHash,
  UNANSWERED_TOOL_RESULT,
} from './default.js'
import {
  isStated,
  type Deviation,
  type RenderedSlot,
  type Restated,
  type Substitution,
} from './events.js'
import {
  AssemblyError,
  resolveConfig,
  type AssemblyInput,
  type PriorStatement,
  type ResolvedConfig,
} from './policy.js'
import {
  unknownPart,
  type Block,
  type OfferedTool,
  type RenderedPart,
  type SamplingParams,
} from './render.js'
import type { ResolvedSlot, ResolvedSlotMember } from './slot-assembly.js'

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
  stepIndex: 0,
  slots: [],
  substitutions: [],
  ...extra,
})

const config = (over: Partial<Parameters<typeof resolveConfig>[0]> = {}): ResolvedConfig =>
  resolveConfig({ budgetLimit: 1_000_000, ...over })

/** A resolved slot member with no resolver behind it — a `value` member, pinned to itself. */
const slotMember = (key: string, text: string): ResolvedSlotMember => ({
  key,
  content: inlineText(text),
  pin: { kind: 'value', value: inlineText(text) },
})

const resolvedSlot = (slot: string, members: readonly ResolvedSlotMember[]): ResolvedSlot => ({
  slot,
  members,
})

/** A `ref` member whose resolver no longer agrees with what was pinned. */
const DRIFTED_MEMBER: ResolvedSlotMember = {
  key: 't1',
  content: inlineText('the ticket right now'),
  pin: {
    kind: 'ref',
    ref: 'ticket://1',
    versionId: 'v1',
    contentHash: 'sha256:the-original-text',
  },
  drift: {
    pinnedHash: 'sha256:the-original-text',
    observedHash: 'sha256:the-ticket-right-now',
  },
}

/** A part as one comparable string, whichever kind it is. */
const shown = (part: RenderedPart): string => {
  switch (part.kind) {
    case 'text':
      return part.text
    case 'tool-call':
      return `call ${part.name}(${part.arguments})`
    case 'tool-result':
      return `${part.isError ? 'error' : 'result'} ${part.toolCallId}: ${part.content}`
    case 'data':
      return `data ${part.source}: ${part.text}`
    default:
      return unknownPart(part)
  }
}

const said = (blocks: readonly Block[]): string[] =>
  blocks.map((block) => `${block.role}:${block.parts.map(shown).join('|')}`)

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

  it('renders the slot block after the transcript, as data parts in a user block', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        slots: [
          resolvedSlot('open-files', [
            slotMember('a.ts', 'contents of a'),
            slotMember('b.ts', 'contents of b'),
          ]),
        ],
      }),
      config({ systemPrompt: { text: 'be brief', version: 'sp@3' } }),
    )
    expect(said(decision.blocks)).toStrictEqual([
      'system:be brief',
      'user:hello',
      'user:data open-files: contents of a\ncontents of b',
    ])
  })

  it('writes no slot block for a declared slot with nothing in it', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { slots: [resolvedSlot('open-files', [])] }),
      config(),
    )
    expect(said(decision.blocks)).toStrictEqual(['user:hello'])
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
    // Strict equality is half the point: a run with no tools and no slots has
    // no `tools` and no `slots` key, rather than an empty something.
    expect(decision.recipe).toStrictEqual({
      headNodeId: nodeId('n1'),
      substitutions: [],
      deviations: [],
      model: 'claude-opus-5',
      providerId: 'anthropic',
      sampling: SAMPLING,
      assemblyPolicyId: 'whorl/default',
      assemblyPolicyVersion: 2,
      reducerVersion: 'whorl/reducer@1',
      resolverVersions: [],
      budgetEstimatorVersion: 'whorl/chars-4@1',
      placementPolicy: 'substitute',
      slotOrderingVersions: [],
      restatementSteps: { systemPrompt: 20, tools: 20, slots: 20 },
      includeDate: false,
      includeInterrupted: false,
      assembledAt: 1_770_000_000_000,
      contextIntegrity: 'reconstructible',
      systemPrompt: { value: 'be brief', hash: systemPromptHash('be brief') },
      systemPromptVersion: 'sp@3',
      toolSchemaVersions: [],
    })
  })

  it('is pure: two identical calls agree', () => {
    const path = [node('n1', 'user', 'hello'), node('n2', 'assistant', 'hi')]
    expect(DEFAULT_POLICY.decide(input(path), config())).toStrictEqual(
      DEFAULT_POLICY.decide(input(path), config()),
    )
  })
})

/** Whether a restated field arrived in full, tolerating its absence. */
const inFull = (field: Restated<unknown> | undefined): boolean =>
  field !== undefined && isStated(field)

describe('restating the system prompt', () => {
  const PROMPT = { text: 'be brief', version: 'sp@3' }
  const HASH = systemPromptHash(PROMPT.text)
  const prior = (extra: Partial<PriorStatement> = {}): PriorStatement => ({
    hash: HASH,
    seq: 4,
    stepIndex: 0,
    ...extra,
  })
  const recipeAt = (stepIndex: number, statement?: PriorStatement, steps?: number) =>
    DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        stepIndex,
        ...(statement === undefined ? {} : { prior: { systemPrompt: statement } }),
      }),
      config({
        systemPrompt: PROMPT,
        ...(steps === undefined ? {} : { restatementSteps: { systemPrompt: steps } }),
      }),
    ).recipe

  it('states the text in full on the first step of a run', () => {
    expect(recipeAt(0).systemPrompt).toStrictEqual({ value: 'be brief', hash: HASH })
  })

  it('points back at the last full statement on the steps in between', () => {
    const recipe = recipeAt(1, prior())
    expect(recipe.systemPrompt).toStrictEqual({ hash: HASH, seq: 4 })
    // The version rides along either way. It is an explainability input, and a
    // reader should not have to follow the hop to learn which template ran.
    expect(recipe.systemPromptVersion).toBe('sp@3')
  })

  it('restates in full when the text changed, whatever the cadence says', () => {
    const recipe = recipeAt(1, prior({ hash: systemPromptHash('something else') }))
    expect(recipe.systemPrompt).toStrictEqual({ value: 'be brief', hash: HASH })
  })

  it('restates in full again every `restatementSteps.systemPrompt` steps', () => {
    expect(inFull(recipeAt(2, prior(), 3).systemPrompt)).toBe(false)
    expect(inFull(recipeAt(3, prior(), 3).systemPrompt)).toBe(true)
  })

  it('counts the cadence from the last full statement, not from the run', () => {
    // Stated at step 5, so under a cadence of 3 the next full statement is at
    // step 8 — not at step 6, which counting from 0 would give.
    const stated = prior({ stepIndex: 5, seq: 20 })
    expect(recipeAt(7, stated, 3).systemPrompt).toStrictEqual({ hash: HASH, seq: 20 })
    expect(inFull(recipeAt(8, stated, 3).systemPrompt)).toBe(true)
  })

  it('writes neither prompt field when the host declared no prompt', () => {
    const recipe = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { stepIndex: 3 }),
      config(),
    ).recipe
    expect('systemPrompt' in recipe).toBe(false)
    expect('systemPromptVersion' in recipe).toBe(false)
    // The cadence is declared config, so it is recorded either way.
    expect(recipe.restatementSteps.systemPrompt).toBe(20)
  })

  it('refuses a cadence that is not a positive integer', () => {
    expect(() => config({ restatementSteps: { systemPrompt: 0 } })).toThrow(TypeError)
    expect(() => config({ restatementSteps: { tools: 2.5 } })).toThrow(TypeError)
  })
})

describe('restating the tools', () => {
  const TOOL: ReadOnlyTool = {
    name: 'read_file',
    description: 'Read a file from disk',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: false,
  }
  const OFFERED: readonly OfferedTool[] = [
    { name: 'read_file', description: 'Read a file from disk', inputSchema: { type: 'object' } },
  ]
  const HASH = toolsHash(OFFERED)
  const recipeAt = (stepIndex: number, statement?: PriorStatement, tool: ReadOnlyTool = TOOL) =>
    DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        stepIndex,
        ...(statement === undefined ? {} : { prior: { tools: statement } }),
      }),
      config({ tools: [tool] }),
    ).recipe

  it('states the request-facing slice in full on the first step', () => {
    // Exactly what the renderer reads — none of the matching or effect fields,
    // which never enter the bytes.
    const recipe = recipeAt(0)
    expect(recipe.tools).toStrictEqual({ value: OFFERED, hash: HASH })
    expect(recipe.toolSchemaVersions).toStrictEqual(['read_file@1'])
  })

  it('points back in between, with the versions still on every record', () => {
    const recipe = recipeAt(1, { hash: HASH, seq: 9, stepIndex: 0 })
    expect(recipe.tools).toStrictEqual({ hash: HASH, seq: 9 })
    expect(recipe.toolSchemaVersions).toStrictEqual(['read_file@1'])
  })

  it('restates when a schema changes, even though nobody bumped the version', () => {
    // The old design trusted `schemaVersion` to identify the bytes, and a
    // forgotten bump was a quiet correctness trap. The hash does not trust:
    // an edited description moves it, bump or no bump.
    const recipe = recipeAt(
      1,
      { hash: HASH, seq: 9, stepIndex: 0 },
      {
        ...TOOL,
        description: 'Read a file',
      },
    )
    expect(inFull(recipe.tools)).toBe(true)
    expect(recipe.toolSchemaVersions).toStrictEqual(['read_file@1'])
  })

  it('writes no `tools` field at all for a run with no tools', () => {
    const recipe = DEFAULT_POLICY.decide(input([node('n1', 'user', 'hello')]), config()).recipe
    expect('tools' in recipe).toBe(false)
    expect(recipe.toolSchemaVersions).toStrictEqual([])
  })
})

describe('restating the slots', () => {
  const SLOT = resolvedSlot('open-files', [slotMember('a.ts', 'contents of a')])
  const RENDERED: readonly RenderedSlot[] = [
    {
      slot: 'open-files',
      members: [{ key: 'a.ts', member: { kind: 'value', value: inlineText('contents of a') } }],
    },
  ]
  const HASH = slotsHash(RENDERED)
  const recipeAt = (stepIndex: number, statement?: PriorStatement) =>
    DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        stepIndex,
        slots: [SLOT],
        ...(statement === undefined ? {} : { prior: { slots: statement } }),
      }),
      config(),
    ).recipe

  it('states every slot in full on the first step', () => {
    const recipe = recipeAt(0)
    expect(recipe.slots).toStrictEqual({ value: RENDERED, hash: HASH })
  })

  it('points back at the last full statement in between', () => {
    const recipe = recipeAt(1, { hash: HASH, seq: 9, stepIndex: 0 })
    expect(recipe.slots).toStrictEqual({ hash: HASH, seq: 9 })
  })

  it('records which resolver ran, and which ordering code ran, per step', () => {
    const resolverVersions = [
      resolvedSlot('ticket', [
        { ...slotMember('t1', 'ticket text'), resolverVersion: 'ticket-resolver@1' },
      ]),
    ]
    const recipe = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { slots: resolverVersions }),
      config(),
    ).recipe
    expect(recipe.resolverVersions).toStrictEqual(['ticket-resolver@1'])
    expect(recipe.slotOrderingVersions).toStrictEqual(['ticket@whorl/slot-order-insertion@1'])
  })

  it('writes no `slots` field at all for a run with no declared slots', () => {
    const recipe = DEFAULT_POLICY.decide(input([node('n1', 'user', 'hello')]), config()).recipe
    expect('slots' in recipe).toBe(false)
    expect(recipe.slotOrderingVersions).toStrictEqual([])
    expect(recipe.resolverVersions).toStrictEqual([])
  })
})

describe('when a slot member drifts', () => {
  it('still shows the model the fresh content', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        slots: [resolvedSlot('ticket', [DRIFTED_MEMBER])],
      }),
      config(),
    )
    expect(said(decision.blocks)).toStrictEqual([
      'user:hello',
      'user:data ticket: the ticket right now',
    ])
  })

  it('records a deviation and downgrades contextIntegrity, rather than failing the step', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        slots: [resolvedSlot('ticket', [DRIFTED_MEMBER])],
      }),
      config(),
    )
    expect(decision.deviations).toContainEqual({
      kind: 'slot-member-drifted',
      slot: 'ticket',
      key: 't1',
      pinnedHash: 'sha256:the-original-text',
      observedHash: 'sha256:the-ticket-right-now',
    })
    expect(decision.recipe.contextIntegrity).toBe('snapshot-only')
  })

  it('stays reconstructible when nothing drifted', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        slots: [resolvedSlot('open-files', [slotMember('a.ts', 'contents of a')])],
      }),
      config(),
    )
    expect(decision.recipe.contextIntegrity).toBe('reconstructible')
  })
})

describe('when a slot is over its budget', () => {
  const OVER: ResolvedSlot = {
    ...resolvedSlot('open-files', [slotMember('b.ts', 'contents of b')]),
    budgetEviction: { maxMembers: 1, evictedCount: 1 },
  }

  it('records how many members did not fit, and how many the slot renders', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { slots: [OVER] }),
      config(),
    )
    expect(decision.deviations).toContainEqual({
      kind: 'slot-budget-evicted',
      slot: 'open-files',
      evictedCount: 1,
      maxMembers: 1,
    })
  })

  it('stays reconstructible, unlike a drift', () => {
    // Which members fit follows from the declaration and the tree, so a rebuild
    // reaches the same answer. A drift is the case where it cannot.
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], { slots: [OVER] }),
      config(),
    )
    expect(decision.recipe.contextIntegrity).toBe('reconstructible')
  })

  it('says nothing when the slot fits', () => {
    const decision = DEFAULT_POLICY.decide(
      input([node('n1', 'user', 'hello')], {
        slots: [resolvedSlot('open-files', [slotMember('a.ts', 'contents of a')])],
      }),
      config(),
    )
    expect(decision.deviations.some((d) => d.kind === 'slot-budget-evicted')).toBe(false)
  })
})

describe('substitutions', () => {
  const summary = node('n6', 'assistant', 'summary of n2 and n3')
  const path = [
    node('n1', 'user', 'hello'),
    node('n2', 'user', 'detail one'),
    node('n3', 'assistant', 'detail two'),
    node('n4', 'user', 'still here'),
    summary,
  ]
  const substitution: Substitution = {
    fromNodeId: nodeId('n2'),
    toNodeId: nodeId('n3'),
    summaryNodeId: nodeId('n6'),
  }

  it('substitutes the summary for the range it replaces, exactly once', () => {
    const decision = DEFAULT_POLICY.decide(input(path, { substitutions: [substitution] }), config())
    expect(said(decision.blocks)).toStrictEqual([
      'user:hello',
      'assistant:summary of n2 and n3',
      'user:still here',
    ])
  })

  it('echoes only substitutions whose full range and summary node are present in path', () => {
    const missingSummary: Substitution = {
      fromNodeId: nodeId('n2'),
      toNodeId: nodeId('n3'),
      summaryNodeId: nodeId('does-not-exist'),
    }
    const decision = DEFAULT_POLICY.decide(
      input(path, { substitutions: [substitution, missingSummary] }),
      config(),
    )
    expect(decision.recipe.substitutions).toStrictEqual([substitution])
    // The unusable one changed nothing about the rendered blocks either.
    expect(said(decision.blocks)).toStrictEqual([
      'user:hello',
      'assistant:summary of n2 and n3',
      'user:still here',
    ])
  })

  it('leaves the path untouched when the range is not found in it', () => {
    const elsewhere: Substitution = {
      fromNodeId: nodeId('n9'),
      toNodeId: nodeId('n9'),
      summaryNodeId: nodeId('n6'),
    }
    const decision = DEFAULT_POLICY.decide(input(path, { substitutions: [elsewhere] }), config())
    expect(decision.recipe.substitutions).toStrictEqual([])
    expect(said(decision.blocks)).toStrictEqual([
      'user:hello',
      'user:detail one',
      'assistant:detail two',
      'user:still here',
      'assistant:summary of n2 and n3',
    ])
  })

  it('replay reproduces the same blocks from `substitutions[]` alone', () => {
    const settings = config()
    const decision = DEFAULT_POLICY.decide(input(path, { substitutions: [substitution] }), settings)
    expect(
      DEFAULT_POLICY.replay(
        input(path, { substitutions: decision.recipe.substitutions }),
        settings,
        decision.deviations,
      ),
    ).toStrictEqual(decision.blocks)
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

  it('rebuilds the same slot block as decide, given the same resolved slots', () => {
    const slots = [resolvedSlot('open-files', [slotMember('a.ts', 'contents of a')])]
    const settings = config({ budgetLimit: 1000, headroom: 0 })
    const decision = DEFAULT_POLICY.decide(input(path, { slots }), settings)
    expect(
      DEFAULT_POLICY.replay(input(path, { slots }), settings, decision.deviations),
    ).toStrictEqual(decision.blocks)
  })

  it('replays a `slot-member-drifted` deviation instead of choking on it', () => {
    const slots = [resolvedSlot('ticket', [DRIFTED_MEMBER])]
    const settings = config({ budgetLimit: 1000, headroom: 0 })
    const decision = DEFAULT_POLICY.decide(input(path, { slots }), settings)
    expect(decision.deviations.some((d) => d.kind === 'slot-member-drifted')).toBe(true)
    expect(
      DEFAULT_POLICY.replay(input(path, { slots }), settings, decision.deviations),
    ).toStrictEqual(decision.blocks)
  })
})

const call = (id: string, name: string, args: string): ToolCall => ({
  toolCallId: toolCallId(id),
  name,
  arguments: inlineText(args, ['tool-io'], 'application/json'),
})

/** An assistant node whose only content is the calls it asked for. */
const asking = (id: string, calls: readonly ToolCall[]): MessageNode => ({
  nodeId: nodeId(id),
  role: 'assistant',
  parts: [],
  toolCalls: calls,
})

const answering = (id: string, forCall: string, text: string, isError = false): MessageNode => ({
  nodeId: nodeId(id),
  role: 'tool',
  parts: [inlineText(text)],
  toolCallId: toolCallId(forCall),
  ...(isError ? { isError: true } : {}),
})

describe('tool calls in the transcript', () => {
  it('renders a call and its result as paired parts, not as text', () => {
    const path = [
      node('n1', 'user', 'what time is it'),
      asking('n2', [call('c1', 'clock', '{"zone":"UTC"}')]),
      answering('n3', 'c1', '12:00'),
      node('n4', 'assistant', 'noon'),
    ]
    const decision = DEFAULT_POLICY.decide(input(path), config())

    expect(said(decision.blocks)).toStrictEqual([
      'user:what time is it',
      'assistant:call clock({"zone":"UTC"})',
      'tool:result c1: 12:00',
      'assistant:noon',
    ])
    expect(decision.deviations).toStrictEqual([])
  })

  it('keeps an error result marked as one', () => {
    const path = [
      node('n1', 'user', 'go'),
      asking('n2', [call('c1', 'clock', '{}')]),
      answering('n3', 'c1', 'no such zone', true),
    ]
    const decision = DEFAULT_POLICY.decide(input(path), config())
    expect(said(decision.blocks)).toContain('tool:error c1: no such zone')
  })
})

describe('unpaired tool calls', () => {
  it('synthesizes a result when the arguments parsed', () => {
    const path = [node('n1', 'user', 'go'), asking('n2', [call('c1', 'clock', '{"zone":"UTC"}')])]
    const decision = DEFAULT_POLICY.decide(input(path), config())

    // The call still goes out, now with an answer beside it. A provider refuses
    // a dangling call, and the model asked a question the world answered badly.
    expect(said(decision.blocks)).toStrictEqual([
      'user:go',
      'assistant:call clock({"zone":"UTC"})',
      `tool:error c1: ${UNANSWERED_TOOL_RESULT}`,
    ])
    expect(decision.deviations).toStrictEqual([
      {
        kind: 'unpaired-tool-call:synthesized',
        toolCallId: toolCallId('c1'),
        result: UNANSWERED_TOOL_RESULT,
      },
    ])
  })

  it('drops the call when the arguments never finished streaming', () => {
    const path = [node('n1', 'user', 'go'), asking('n2', [call('c1', 'clock', '{"zone":"U')])]
    const decision = DEFAULT_POLICY.decide(input(path), config())

    // Nothing honest to report about a question that was never fully asked, so
    // the node goes with it — it held nothing else.
    expect(said(decision.blocks)).toStrictEqual(['user:go'])
    expect(decision.deviations).toStrictEqual([
      {
        kind: 'unpaired-tool-call:dropped',
        toolCallId: toolCallId('c1'),
        nodeIds: [nodeId('n2')],
      },
    ])
  })

  it('keeps the message when only one of its calls is broken', () => {
    const path = [
      node('n1', 'user', 'go'),
      {
        ...asking('n2', [call('c1', 'clock', '{"zone":"UTC"}'), call('c2', 'clock', '{"zone')]),
        parts: [inlineText('checking two zones')],
      },
    ]
    const decision = DEFAULT_POLICY.decide(input(path), config())

    expect(said(decision.blocks)).toStrictEqual([
      'user:go',
      'assistant:checking two zones|call clock({"zone":"UTC"})',
      `tool:error c1: ${UNANSWERED_TOOL_RESULT}`,
    ])
    expect(decision.deviations).toHaveLength(2)
  })

  it('leaves an answered call alone', () => {
    const path = [
      node('n1', 'user', 'go'),
      asking('n2', [call('c1', 'clock', '{}')]),
      answering('n3', 'c1', '12:00'),
    ]
    expect(DEFAULT_POLICY.decide(input(path), config()).deviations).toStrictEqual([])
  })
})

describe('replay, with tool calls', () => {
  const cases: readonly (readonly [string, readonly MessageNode[]])[] = [
    [
      'a paired call',
      [
        node('n1', 'user', 'go'),
        asking('n2', [call('c1', 'clock', '{}')]),
        answering('n3', 'c1', '12:00'),
      ],
    ],
    ['a synthesized result', [node('n1', 'user', 'go'), asking('n2', [call('c1', 'clock', '{}')])]],
    ['a dropped call', [node('n1', 'user', 'go'), asking('n2', [call('c1', 'clock', '{"z')])]],
  ]

  for (const [name, path] of cases) {
    it(`reaches the same blocks for ${name}`, () => {
      const settings = config()
      const decision = DEFAULT_POLICY.decide(input(path), settings)
      expect(DEFAULT_POLICY.replay(input(path), settings, decision.deviations)).toStrictEqual(
        decision.blocks,
      )
    })
  }

  it('rebuilds the recorded wording, not today’s', () => {
    const path = [node('n1', 'user', 'go'), asking('n2', [call('c1', 'clock', '{}')])]
    const blocks = DEFAULT_POLICY.replay(input(path), config(), [
      { kind: 'unpaired-tool-call:synthesized', toolCallId: 'c1', result: 'what v1 used to say' },
    ])
    // A record written under an older policy version carries that version's
    // text. Rebuilding with today's would produce bytes the run never sent.
    expect(said(blocks)).toContain('tool:error c1: what v1 used to say')
  })

  it('refuses a deviation it cannot read', () => {
    expect(() =>
      DEFAULT_POLICY.replay(input([node('n1', 'user', 'go')]), config(), [
        { kind: 'unpaired-tool-call:dropped' },
      ]),
    ).toThrow(/needs a toolCallId/)
  })
})
