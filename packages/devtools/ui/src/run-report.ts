/**
 * Lookups over the run reports the server sends with the timeline.
 *
 * A run report is the server's account of one run: each step, model call,
 * reply check and tool call, the host's records of outside calls nested under
 * the tool call that made them, and every run the run started nested where it
 * ran. The server builds one for each run that no other run started. So a run
 * beneath another, such as a compaction, is found by walking down from its
 * parent. Every view reads reports through the walk here, so no view needs to
 * know where in the tree a node can sit.
 *
 * The cost on a report already holds everything beneath it. Nothing here adds
 * a run's figure to its parent's, because the parent's figure holds it.
 *
 * Framework-free and unit-tested.
 */

import type { HostRecord } from '../../dist/index.js'
import type { CostRollup, ReportNode, RunReport } from '../../dist/advanced.js'

export type ToolCallNode = Extract<ReportNode, { readonly kind: 'tool-call' }>

/** The nodes directly under a node. A run beneath has its own steps, and the walk goes into them. */
function childrenOf(node: ReportNode): readonly ReportNode[] {
  if (node.kind === 'sub-run') return nodesOf(node.report)
  if ('children' in node) return node.children
  return []
}

/** Every node a run holds at its top level: each step's, then the loose ones. */
function nodesOf(report: RunReport): readonly ReportNode[] {
  return [...report.steps.flatMap((step) => step.children), ...report.loose]
}

/** Every node in the reports, parents before their children, runs beneath included. */
function* eachNode(reports: readonly RunReport[]): Generator<ReportNode> {
  const stack = reports.flatMap((report) => nodesOf(report)).toReversed()
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    yield node
    stack.push(...childrenOf(node).toReversed())
  }
}

/** The report of a run, found at any depth. */
export function findReport(
  reports: readonly RunReport[] | undefined,
  runId: string,
): RunReport | undefined {
  for (const report of reports ?? []) if (String(report.runId) === runId) return report
  for (const node of eachNode(reports ?? [])) {
    if (node.kind === 'sub-run' && String(node.report.runId) === runId) return node.report
  }
  return undefined
}

/** The node of a tool call, found at any depth. */
export function findToolCall(
  reports: readonly RunReport[] | undefined,
  toolCallId: string,
): ToolCallNode | undefined {
  for (const node of eachNode(reports ?? [])) {
    if (node.kind === 'tool-call' && node.toolCallId === toolCallId) return node
  }
  return undefined
}

/** How a host record was costed, found by the record's id at any depth. */
export function recordCost(
  reports: readonly RunReport[] | undefined,
  recordId: string,
): Extract<ReportNode, { readonly kind: 'host-record' }>['cost'] | undefined {
  for (const node of eachNode(reports ?? [])) {
    if (node.kind === 'host-record' && node.record.id === recordId) return node.cost
  }
  return undefined
}

/**
 * The tokens of every run no other run started, added up. A report's counts
 * already hold its runs beneath and the model calls the host recorded, so the
 * sum over the conversation matches its runs' own rows.
 */
export function conversationTokens(
  reports: readonly RunReport[] | undefined,
): RunReport['tokens']['modelCalls'] | undefined {
  if (reports === undefined) return undefined
  const sums = reports.flatMap((report) => [report.tokens.modelCalls, report.tokens.hostRecords])
  const total = (pick: (sum: (typeof sums)[number]) => number): number =>
    sums.reduce((so, sum) => so + pick(sum), 0)
  return {
    inputTokens: total((sum) => sum.inputTokens),
    outputTokens: total((sum) => sum.outputTokens),
    cacheReadTokens: total((sum) => sum.cacheReadTokens),
    cacheWriteTokens: total((sum) => sum.cacheWriteTokens),
  }
}

/** Every host record in the reports, oldest first. */
export function recordsOf(reports: readonly RunReport[] | undefined): readonly HostRecord[] {
  const found: HostRecord[] = []
  for (const node of eachNode(reports ?? [])) {
    if (node.kind === 'host-record') found.push(node.record)
  }
  return found.toSorted((a, b) => a.ts - b.ts)
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** What a rollup leaves out, one phrase for each kind of gap. Empty when the figure is a bill. */
export function costGaps(cost: CostRollup): readonly string[] {
  const gaps: string[] = []
  if (cost.unpricedModelCalls > 0) {
    gaps.push(`${plural(cost.unpricedModelCalls, 'model call', 'model calls')} with no price`)
  }
  if (cost.unmeteredModelCalls > 0) {
    gaps.push(
      `${plural(cost.unmeteredModelCalls, 'request', 'requests')} that may have been billed and reported no usage`,
    )
  }
  if (cost.hostRecords.unpriced > 0) {
    gaps.push(`${plural(cost.hostRecords.unpriced, 'outside call', 'outside calls')} with no price`)
  }
  for (const apart of cost.apart) {
    gaps.push(`${apart.amount.toFixed(6)} ${apart.currency} your code gave for outside calls`)
  }
  return gaps
}
