/**
 * The eviction search.
 *
 * It is its own file because it is the one part of assembly with a decision in
 * it, and the one part where being wrong is invisible: a policy that evicts one
 * group too many produces a payload that still works, still answers, and quietly
 * forgot something.
 *
 * The search runs against `budgetLimit * (1 - headroom)`, not against the limit
 * itself. Summed per-group counts are approximate, so the target holds back
 * slack. The real limit is checked once, later, against the rendered bytes.
 */

import type { NodeId } from '../events/index.js'
import type { Block } from './render.js'

/**
 * A unit of eviction: everything that has to leave together.
 *
 * A tool result without its call is a transcript that lies about what happened,
 * so an assistant node and the tool result blocks after it are one group.
 *
 * @advanced
 */
export interface Group {
  readonly blocks: readonly Block[]
  readonly nodeIds: readonly NodeId[]
  readonly cost: number
  /**
   * Never evicted. That is the newest user message, and any group holding a
   * node in the `kept` set handed to {@link groupBlocks}: a result its tool
   * asked to keep, with the call that asked for it.
   */
  readonly pinned: boolean
}

/**
 * What dropping old turns to fit the budget kept and dropped.
 *
 * @advanced
 */
export interface EvictionResult {
  readonly kept: readonly Group[]
  readonly dropped: readonly Group[]
  /** Summed estimate of everything dropped, which is what the deviation records. */
  readonly droppedEstimate: number
  /** Still over target with nothing left that may be dropped. */
  readonly overBudget: boolean
}

interface Draft {
  readonly blocks: Block[]
  readonly nodeIds: NodeId[]
  cost: number
}

/**
 * Groups the transcript blocks, oldest first.
 *
 * A `tool` block joins the group before it; anything else starts a new one. A
 * leading `tool` block with nothing ahead of it starts its own group rather
 * than being dropped on the floor — the tree should not produce one, and
 * silently losing it would be worse than carrying it.
 *
 * @internal
 */
export function groupBlocks(
  blocks: readonly Block[],
  cost: (block: Block) => number,
  kept: ReadonlySet<NodeId> = new Set(),
): readonly Group[] {
  const drafts: Draft[] = []
  for (const block of blocks) {
    const last = drafts.at(-1)
    const draft =
      block.role === 'tool' && last !== undefined ? last : { blocks: [], nodeIds: [], cost: 0 }
    if (draft !== last) drafts.push(draft)
    draft.blocks.push(block)
    if (block.nodeId !== undefined) draft.nodeIds.push(block.nodeId)
    draft.cost += cost(block)
  }

  // The newest user message is never evicted. It is the message being answered,
  // and a request that drops it is answering nothing.
  const newestUser = drafts.findLastIndex((draft) =>
    draft.blocks.some((block) => block.role === 'user'),
  )
  return drafts.map((draft, index) => ({
    blocks: draft.blocks,
    nodeIds: draft.nodeIds,
    cost: draft.cost,
    pinned: index === newestUser || draft.nodeIds.some((id) => kept.has(id)),
  }))
}

/**
 * `floor(budgetLimit * (1 - headroom))`.
 *
 * @internal
 */
export function evictionTarget(budgetLimit: number, headroom: number): number {
  return Math.floor(budgetLimit * (1 - headroom))
}

/**
 * Drops whole groups, oldest first, until the total fits under `target`.
 *
 * `fixedCost` is what never leaves the payload — the system prompt and the
 * slot block — charged against the target before the search starts.
 *
 * Whole groups, never parts of them. A reader diffing the payload against the
 * tree can see a missing node; half a message looks like corruption.
 *
 * @advanced
 */
export function evict(groups: readonly Group[], fixedCost: number, target: number): EvictionResult {
  let total = groups.reduce((sum, group) => sum + group.cost, fixedCost)
  const kept: Group[] = []
  const dropped: Group[] = []

  for (const group of groups) {
    if (group.pinned || total <= target) {
      kept.push(group)
      continue
    }
    total -= group.cost
    dropped.push(group)
  }

  return {
    kept,
    dropped,
    droppedEstimate: dropped.reduce((sum, group) => sum + group.cost, 0),
    overBudget: total > target,
  }
}
