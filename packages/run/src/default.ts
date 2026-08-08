/**
 * `whorl/default@1` — the policy a host that writes no code gets.
 *
 * Three regions in order: the system prompt, the slot block, then the
 * transcript. The slot block sits in the system region rather than after the
 * transcript, because Anthropic's Messages API takes the system prompt as a
 * top-level parameter and a trailing block would have to become somebody's
 * turn — changing whose words the model thinks it is reading.
 *
 * `decide` walks the path, measures, and works out what to leave out. `render`
 * makes no choices, which is why it lives in a provider package and not here.
 * `replay` reaches the same blocks from what was recorded, running no
 * estimator.
 */

import type { MessageNode } from '@rharvey/whorl-conversation'
import { nodeId, type ContentPart, type NodeId } from '@rharvey/whorl-events'
import { utf8Bytes } from './content.js'
import type { Deviation, RecordedDeviation } from './events.js'
import { evict, evictionTarget, groupBlocks } from './evict.js'
import {
  AssemblyError,
  type AssemblyInput,
  type AssemblyPolicy,
  type Decision,
  type Estimator,
  type PolicyRecipe,
  type ResolvedConfig,
} from './policy.js'
import type { Block, BlockRole, RenderedPart } from './render.js'

export const DEFAULT_POLICY_ID = 'whorl/default'
export const DEFAULT_POLICY_VERSION = 1

/** No custom reducer is declared, so the recipe records the framework's. */
export const FRAMEWORK_REDUCER_VERSION = 'whorl/reducer@1'

/** How often full slot membership is restated. Nothing has slots yet. */
export const SLOT_RESTATEMENT_STEPS = 20

/**
 * The fixed tombstone that stands where a secret was.
 *
 * `event-taxonomy.md` fixes the wording rather than letting a host choose it,
 * so that `renderedHash` covers it like everything else in the payload. It
 * gives the spirit and one example; this is the exact string, and changing it
 * is an `assemblyPolicyVersion` bump.
 */
export function secretTombstone(part: ContentPart): string {
  return `[secret removed: ${part.mediaType}, ${part.bytes} bytes]`
}

/** UTC and no locale, because the bytes have to be the same on every machine. */
function dateLine(assembledAt: number): string {
  return `Current date: ${new Date(assembledAt).toISOString().slice(0, 10)}`
}

function renderPart(part: ContentPart): RenderedPart {
  // The tag check as well as the kind check. `tagAtEmit` turns a secret into a
  // `dropped` part before it reaches the log, so the second case should be
  // unreachable — and a secret rendered verbatim because it took an unexpected
  // route is not a failure this policy is willing to have.
  if (part.kind === 'dropped' || part.tags.includes('secret')) {
    return { kind: 'text', text: secretTombstone(part) }
  }
  if (part.kind === 'inline') return { kind: 'text', text: part.data }
  throw new AssemblyError(
    'unresolvable-ref',
    `a ref part (${part.uri}) needs a resolver, and none is declared`,
  )
}

/**
 * One node, one block.
 *
 * The reasoning block rides along only when it came from the provider being
 * called. A block minted by one provider is meaningless to another, and the
 * omission is not a deviation — the node names its provider and the request
 * names its own, so the decision replays from what is already recorded.
 */
function toBlock(node: MessageNode, providerId: string): Block {
  const base: Block = {
    role: node.role satisfies BlockRole,
    parts: node.parts.map(renderPart),
    nodeId: node.nodeId,
  }
  if (node.reasoning === undefined || node.reasoning.provider !== providerId) return base
  return { ...base, reasoning: node.reasoning }
}

/** The system prompt and the date line. The slot block joins them once slots exist. */
function systemRegion(input: AssemblyInput, config: ResolvedConfig): readonly Block[] {
  const lines: string[] = []
  if (config.systemPrompt !== undefined) lines.push(config.systemPrompt.text)
  if (config.includeDate) lines.push(dateLine(input.assembledAt))
  if (lines.length === 0) return []
  return [{ role: 'system', parts: lines.map((text) => ({ kind: 'text', text }) as const) }]
}

/**
 * The transcript, before eviction.
 *
 * `interrupted` nodes are excluded unless the host asked for them, and the
 * exclusion is not recorded. A reader has the flag on the node and the policy
 * version, so replaying the decision needs nothing else.
 */
function transcript(input: AssemblyInput, config: ResolvedConfig): readonly Block[] {
  return input.path
    .filter((node) => config.includeInterrupted || node.interrupted !== true)
    .map((node) => toBlock(node, input.providerId))
}

function blockCost(estimator: Estimator, block: Block): number {
  const parts = block.parts.reduce((sum, part) => sum + estimator.measure(utf8Bytes(part.text)), 0)
  // A ref is measured by the `bytes` it already carries, so a reasoning block
  // held in the blob store never has to be fetched to be counted.
  return block.reasoning === undefined
    ? parts
    : parts + estimator.measure(block.reasoning.block.bytes)
}

function recipe(
  input: AssemblyInput,
  config: ResolvedConfig,
  headNodeId: NodeId,
  deviations: readonly Deviation[],
): PolicyRecipe {
  const base: PolicyRecipe = {
    headNodeId,
    substitutions: [],
    deviations,
    slots: [],
    model: input.model,
    providerId: input.providerId,
    sampling: input.sampling,
    assemblyPolicyId: DEFAULT_POLICY_ID,
    assemblyPolicyVersion: DEFAULT_POLICY_VERSION,
    reducerVersion: FRAMEWORK_REDUCER_VERSION,
    resolverVersions: [],
    budgetEstimatorVersion: config.estimator.version,
    placementPolicy: config.placementPolicy,
    slotOrderingVersions: [],
    slotRestatementSteps: SLOT_RESTATEMENT_STEPS,
    assembledAt: input.assembledAt,
    contextIntegrity: 'reconstructible',
  }
  // Spread rather than a key set to undefined: `exactOptionalPropertyTypes`
  // makes "absent" and "present and undefined" different, and the event should
  // not carry a key it has nothing to say about.
  return config.systemPrompt === undefined
    ? base
    : { ...base, systemPromptVersion: config.systemPrompt.version }
}

/**
 * Reads `nodeIds` off a recorded deviation, which came from JSON and is
 * `unknown` until checked.
 *
 * An entry that is not a string is skipped rather than throwing. The deviation
 * still says something was evicted, and refusing the whole record over one bad
 * entry loses more than it protects.
 */
function readNodeIds(value: unknown): readonly NodeId[] {
  if (!Array.isArray(value)) return []
  const entries: readonly unknown[] = value
  const ids: NodeId[] = []
  for (const entry of entries) {
    if (typeof entry === 'string' && entry.length > 0) ids.push(nodeId(entry))
  }
  return ids
}

function headOf(input: AssemblyInput): NodeId {
  const head = input.path.at(-1)
  if (head === undefined) {
    throw new AssemblyError('empty-path', 'there is nothing to assemble: the path is empty')
  }
  return head.nodeId
}

export const DEFAULT_POLICY: AssemblyPolicy = {
  id: DEFAULT_POLICY_ID,
  version: DEFAULT_POLICY_VERSION,

  decide(input: AssemblyInput, config: ResolvedConfig): Decision {
    const headNodeId = headOf(input)
    const system = systemRegion(input, config)
    const cost = (block: Block): number => blockCost(config.estimator, block)
    const fixedCost = system.reduce((sum, block) => sum + cost(block), 0)

    const result = evict(
      groupBlocks(transcript(input, config), cost),
      fixedCost,
      evictionTarget(config.budgetLimit, config.headroom),
    )

    // One deviation for the whole search, carrying every dropped node. The
    // payload the taxonomy names is `nodeIds[]`, not one record per node.
    const deviations: readonly Deviation[] =
      result.dropped.length === 0
        ? []
        : [
            {
              kind: 'evicted',
              nodeIds: result.dropped.flatMap((group) => group.nodeIds),
              estimatedTokens: result.droppedEstimate,
            },
          ]

    return {
      blocks: [...system, ...result.kept.flatMap((group) => group.blocks)],
      deviations,
      recipe: recipe(input, config, headNodeId, deviations),
      overBudget: result.overBudget,
    }
  },

  replay(
    input: AssemblyInput,
    config: ResolvedConfig,
    deviations: readonly RecordedDeviation[],
  ): readonly Block[] {
    headOf(input)
    const evicted = new Set<string>()
    for (const deviation of deviations) {
      if (deviation.kind === 'evicted') {
        for (const node of readNodeIds(deviation['nodeIds'])) evicted.add(node)
        continue
      }
      // The taxonomy's third reconstruction outcome: inputs unavailable. Not
      // "no deviation", and certainly not a fresh decision — the recorded one
      // already answered a question this build cannot ask again.
      throw new AssemblyError(
        'unknown-deviation',
        `cannot replay a deviation of kind ${deviation.kind}`,
      )
    }

    return [
      ...systemRegion(input, config),
      ...transcript(input, config).filter(
        (block) => block.nodeId === undefined || !evicted.has(block.nodeId),
      ),
    ]
  },
}
