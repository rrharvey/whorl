/**
 * Merges a conversation's message rows with the runs recorded around them,
 * so the canvas can show each run's activity right before the message it
 * produced. Framework-free and unit-tested.
 */

import type { GraphRow, TreeNodeRef } from './tree.js'

export interface FlowRun {
  readonly runId: string
  readonly startedAt?: number
  readonly endedAt?: number
}

export type FlowItem<T extends TreeNodeRef, R extends FlowRun> =
  | { readonly kind: 'message'; readonly row: GraphRow<T> }
  | {
      readonly kind: 'run'
      readonly run: R
      /** Columns whose graph lines pass through the run's rows, so the tree stays drawn behind them. */
      readonly lines: readonly number[]
      /** The message row the run leads into is dimmed together with it. */
      readonly anchorNodeId?: string
    }

/**
 * A run is placed right before the first message whose append time falls
 * inside the run's recorded window — the message it produced. A run that
 * produced no message (a sub-run, a failure) is placed before the first
 * message appended after it started, so it still shows up where it happened.
 * Runs with no recorded window at all come last, unanchored.
 */
export function assembleFlow<T extends TreeNodeRef & { readonly ts?: number }, R extends FlowRun>(
  rows: readonly GraphRow<T>[],
  runs: readonly R[],
): FlowItem<T, R>[] {
  const anchorRow = new Map<string, number>()
  for (const run of runs) {
    if (run.startedAt === undefined) continue
    const started = run.startedAt
    for (const [index, row] of rows.entries()) {
      const ts = row.node.ts
      if (ts === undefined) continue
      const inWindow = run.endedAt !== undefined && ts >= started && ts <= run.endedAt
      if (inWindow || ts > started) {
        anchorRow.set(run.runId, index)
        break
      }
    }
  }

  const byRow = new Map<number, R[]>()
  const unanchored: R[] = []
  for (const run of runs) {
    const index = anchorRow.get(run.runId)
    if (index === undefined) {
      unanchored.push(run)
      continue
    }
    const group = byRow.get(index)
    if (group === undefined) byRow.set(index, [run])
    else group.push(run)
  }

  const items: FlowItem<T, R>[] = []
  for (const [index, row] of rows.entries()) {
    // The line coming down into this row's dot also runs behind any run
    // rows placed above it.
    const lines = row.enters ? [...row.through, row.column] : row.through
    for (const run of byRow.get(index) ?? []) {
      items.push({ kind: 'run', run, lines, anchorNodeId: row.node.nodeId })
    }
    items.push({ kind: 'message', row })
  }
  for (const run of unanchored) {
    items.push({ kind: 'run', run, lines: [] })
  }
  return items
}

/** One stretch of the canvas: a branch's own messages, in the order they render. */
export interface FlowSegment<T extends TreeNodeRef, R extends FlowRun> {
  readonly items: FlowItem<T, R>[]
  /** How many of those items are messages — what the header counts. */
  messages: number
  /** Absent on the first stretch, which starts at the conversation's root. */
  readonly fork?: { readonly fromNodeId: string; readonly fromColumn: number }
  /** The last message in the stretch, so a header can say where the branch ends up. */
  tipNodeId?: string
}

/**
 * Cuts the flow into one stretch per branch, so each can carry a heading that
 * sticks to the top of the canvas while that branch is on screen. A branch's
 * messages always render together, so a new stretch starts at every message
 * that split off from an earlier one.
 */
export function splitBranches<T extends TreeNodeRef, R extends FlowRun>(
  items: readonly FlowItem<T, R>[],
): FlowSegment<T, R>[] {
  const segments: FlowSegment<T, R>[] = []
  let current: FlowSegment<T, R> | undefined
  for (const item of items) {
    const fork = item.kind === 'message' ? item.row.fork : undefined
    if (current === undefined || fork !== undefined) {
      // Runs render just above the message they produced, so any sitting at
      // the end of the last stretch belong to this branch's first message.
      const carried: FlowItem<T, R>[] = []
      const startsWith = item.kind === 'message' ? item.row.node.nodeId : undefined
      const before = current?.items ?? []
      while (before.length > 0) {
        const last = before[before.length - 1]
        if (last === undefined || last.kind !== 'run' || last.anchorNodeId !== startsWith) break
        before.pop()
        carried.unshift(last)
      }
      current = { items: carried, messages: 0, ...(fork === undefined ? {} : { fork }) }
      segments.push(current)
    }
    current.items.push(item)
    if (item.kind === 'message') {
      current.messages += 1
      current.tipNodeId = item.row.node.nodeId
    }
  }
  return segments
}
