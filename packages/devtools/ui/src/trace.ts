/**
 * One run as a table, read from the run's report: a row for everything the
 * run did, in the order it started, with what each sent, got back, cost and
 * took.
 *
 * Each step gives a row for its model call, its reply check and each tool
 * call. The time before a request is no row, because nothing in it can be
 * opened: the call's own timing shows it. What ran in that time, such as a
 * compaction, is a row in front of the call. The outside calls a tool's code
 * recorded sit under the tool call, one row each. A run the run started sits
 * under the tool call or step it ran in, with its own rows under it. `depth`
 * says how far in a row sits.
 *
 * Every row also carries when it started and ended, so the table can draw the
 * rows as bars on one shared time axis. A reader sees at a glance which call
 * the run spent its time in.
 *
 * The server builds the report. This only lays it out, so the table, the
 * command line and the HTTP route all show the same figures. Framework-free
 * and unit-tested.
 */

import type { CostRollup, ReportNode, RunReport } from '../../dist/advanced.js'
import type { Thing } from './chat.js'

/** A model call's price with a figure per usage field, or the reason it has none. */
export type CostFigure = Extract<ReportNode, { readonly kind: 'model-call' }>['cost']

/** How an outside call was costed: priced by the sheet, stated by the tool's code, unpriced, or not at all. */
export type HostCost = Extract<ReportNode, { readonly kind: 'host-record' }>['cost']

/** The four token counts, summed. */
export type TokenSums = RunReport['tokens']['modelCalls']

/** What a row's cost cell reads from. */
export type RowCost =
  /** A model call, or what a cancelled run spent on the request it cut off. */
  | { readonly kind: 'figure'; readonly figure: CostFigure }
  | { readonly kind: 'host'; readonly cost: HostCost }
  /** A tool call or a run beneath: everything under it, added up. */
  | { readonly kind: 'rollup'; readonly cost: CostRollup }

export type TraceRowKind = 'model' | 'guardrail' | 'tool' | 'record' | 'run' | 'cancelled'

export interface TraceRow {
  readonly kind: TraceRowKind
  /** How far in the row sits: 0 for a step's own work, one more under a tool call or a run beneath. */
  readonly depth: number
  /** The run whose report holds the row. */
  readonly runId: string
  /** What this row stands for. Absent on an outside call, which is found by its record's id. */
  readonly thing?: Thing
  /** The id of an outside call's record. */
  readonly recordId?: string
  /** The model, the tool's name, the reply check's id, the outside call's label, or the kind of a run beneath. */
  readonly name: string
  /** On a model call: the run's model call before it used the same model, so its name says nothing new. */
  readonly sameModel?: true
  /** The word the tool's code recorded for the kind of outside call it was. */
  readonly recordKind?: string
  /** Set on a check that judged the text a tool offered to end the turn with. */
  readonly ofEnding?: true
  readonly stepIndex?: number
  /**
   * How the row came out, in the record's own word. A model call shows its
   * `stopReason`, or `failed`. `open` means nothing has ended it yet, and
   * `waiting` means the run stopped until someone answers.
   */
  readonly outcome: string
  /** The row ended badly: a failed call, an error result, a denial or an expiry. */
  readonly bad: boolean
  /** Times the request was sent again. Zero on anything but a model call. */
  readonly retries: number
  /** The delay the adapter planned between attempts. It sits inside the call's time. */
  readonly retryWaitMs?: number
  readonly inputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
  readonly outputTokens?: number
  readonly cost?: RowCost
  readonly startTs: number
  /** Absent while the row is still open. */
  readonly endTs?: number
  readonly tookMs?: number
  /** On a tool call: the time its outside calls cover, overlaps counted once. */
  readonly outsideMs?: number
  /** On a tool call: the handler's own time, less its outside calls and any run beneath. */
  readonly ownMs?: number
  /** On an outside call: it carries a cost and a run beneath ran inside it, so it may count that run twice. */
  readonly overlapsSubRun?: boolean
  /** On a tool call that ran at the same time as others of its step: where it sits in that batch. */
  readonly batch?: TraceBatch
}

/** A tool call's place in the batch of calls it ran beside. */
export interface TraceBatch {
  /** Where the call sits, counting from 0, in the order the model asked. */
  readonly index: number
  readonly size: number
  /** How many of the batch could run at once. */
  readonly concurrency: number
}

export interface RunTrace {
  readonly runId: string
  readonly rows: readonly TraceRow[]
  /** The ends of the time axis: the run's first event, and its last or the last row's end. */
  readonly startTs: number
  readonly endTs: number
  /** Every token the run's model calls and its outside calls used, runs beneath included. */
  readonly tokens: TokenSums
  /** The run's complete cost, runs beneath and outside calls included. */
  readonly cost: CostRollup
}

const TOOL_WORDS: Readonly<Record<ToolCallNodeOutcome, string>> = {
  completed: 'ok',
  failed: 'failed',
  denied: 'denied',
  expired: 'expired',
  open: 'open',
}

type ToolCallNodeOutcome = Extract<ReportNode, { readonly kind: 'tool-call' }>['outcome']

function addTokens(...sums: readonly TokenSums[]): TokenSums {
  return {
    inputTokens: sums.reduce((total, sum) => total + sum.inputTokens, 0),
    outputTokens: sums.reduce((total, sum) => total + sum.outputTokens, 0),
    cacheReadTokens: sums.reduce((total, sum) => total + sum.cacheReadTokens, 0),
    cacheWriteTokens: sums.reduce((total, sum) => total + sum.cacheWriteTokens, 0),
  }
}

/** The token cells of a row, from a usage record or a sum. */
function tokenCells(
  usage:
    | {
        readonly inputTokens: number
        readonly outputTokens: number
        readonly cacheReadTokens?: number
        readonly cacheWriteTokens?: number
      }
    | undefined,
): Pick<TraceRow, 'inputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens'> {
  if (usage === undefined) return {}
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
  }
}

function spanCells(span: {
  readonly startTs: number
  readonly endTs?: number
  readonly tookMs?: number
}): Pick<TraceRow, 'startTs' | 'endTs' | 'tookMs'> {
  return {
    startTs: span.startTs,
    ...(span.endTs === undefined ? {} : { endTs: span.endTs }),
    ...(span.tookMs === undefined ? {} : { tookMs: span.tookMs }),
  }
}

/** The trace of one run's report, runs beneath it included. */
export function buildTrace(report: RunReport): RunTrace {
  const rows: TraceRow[] = []
  addRun(rows, report, 0)
  const startTs = report.span.startTs
  let endTs = report.span.endTs ?? startTs
  if (report.span.endTs === undefined) {
    // An open run has no end yet. The axis stretches to the last thing seen.
    for (const row of rows) endTs = Math.max(endTs, row.endTs ?? row.startTs)
  }
  return {
    runId: String(report.runId),
    rows,
    startTs,
    endTs,
    tokens: addTokens(report.tokens.modelCalls, report.tokens.hostRecords),
    cost: report.cost,
  }
}

function addRun(rows: TraceRow[], report: RunReport, depth: number): void {
  let model: string | undefined
  for (const step of report.steps) {
    const { stepIndex } = step
    const sent = step.children.some((node) => node.kind === 'model-call')
    for (const node of step.children) {
      if (node.kind === 'before-request') {
        for (const child of node.children) addNode(rows, child, report, stepIndex, depth)
        // A step that never sent its request still gets a row, because that
        // row is where the reader finds what the step got ready and why it stopped.
        if (!sent)
          rows.push(unsentCall(node.span, step.outcome, String(report.runId), stepIndex, depth))
      } else {
        addNode(rows, node, report, stepIndex, depth, model)
        if (node.kind === 'model-call') model = node.model ?? model
      }
    }
  }
  for (const node of report.loose) addNode(rows, node, report, undefined, depth)
}

/** The model call of a step that is still getting its request ready, or ended before it sent one. */
function unsentCall(
  span: Extract<ReportNode, { readonly kind: 'before-request' }>['span'],
  outcome: RunReport['steps'][number]['outcome'],
  runId: string,
  stepIndex: number,
  depth: number,
): TraceRow {
  return {
    kind: 'model',
    depth,
    runId,
    thing: { kind: 'call', runId, stepIndex },
    name: 'model call',
    stepIndex,
    outcome: outcome === 'open' ? 'open' : 'not sent',
    bad: outcome === 'failed',
    retries: 0,
    ...spanCells(span),
  }
}

function addNode(
  rows: TraceRow[],
  node: ReportNode,
  run: RunReport,
  stepIndex: number | undefined,
  depth: number,
  /** The model the run's last model call used. */
  lastModel?: string,
): void {
  const runId = String(run.runId)
  const step = stepIndex === undefined ? {} : { stepIndex }
  // The request and its reply check both open the step's model call, which is
  // where the panel shows them.
  const stepCall: Partial<Pick<TraceRow, 'thing'>> =
    stepIndex === undefined ? {} : { thing: { kind: 'call', runId, stepIndex } }
  const under = (children: readonly ReportNode[]): void => {
    for (const child of children) addNode(rows, child, run, stepIndex, depth + 1)
  }

  switch (node.kind) {
    case 'before-request':
      // Drawn by the step that holds it, never on its own.
      return
    case 'model-call': {
      const failed = node.outcome === 'failed' || node.outcome === 'abandoned'
      rows.push({
        kind: 'model',
        depth,
        runId,
        ...stepCall,
        name: node.model ?? 'model call',
        ...(node.model !== undefined && node.model === lastModel
          ? { sameModel: true as const }
          : {}),
        ...step,
        outcome: failed
          ? node.outcome
          : node.outcome === 'open'
            ? 'open'
            : (node.stopReason ?? 'completed'),
        bad: failed,
        retries: node.retryCount ?? 0,
        ...(node.retryWaitMs === undefined ? {} : { retryWaitMs: node.retryWaitMs }),
        ...tokenCells(node.usage),
        cost: { kind: 'figure', figure: node.cost },
        ...spanCells(node.span),
      })
      return
    }
    case 'guardrail': {
      rows.push({
        kind: 'guardrail',
        depth,
        runId,
        ...stepCall,
        name: node.guardrailId,
        ...(node.fromToolCall === undefined ? {} : { ofEnding: true as const }),
        ...step,
        outcome: retryOutcome(node.verdict, node.retry),
        bad: node.verdict === 'error',
        retries: 0,
        ...spanCells(node.span),
      })
      under(node.children)
      return
    }
    case 'tool-call': {
      const word =
        node.fulfilledBy === 'system'
          ? 'not run'
          : node.outcome === 'completed' && node.isError === true
            ? 'error result'
            : node.outcome === 'open' && run.waitingOnToolCallId === node.toolCallId
              ? 'waiting'
              : TOOL_WORDS[node.outcome]
      rows.push({
        kind: 'tool',
        depth,
        runId,
        thing: { kind: 'tool', toolCallId: node.toolCallId },
        name: node.name,
        ...step,
        outcome: word,
        bad:
          node.outcome === 'failed' ||
          node.outcome === 'denied' ||
          node.outcome === 'expired' ||
          node.isError === true,
        retries: 0,
        cost: { kind: 'rollup', cost: node.cost },
        ...spanCells(node.span),
        outsideMs: node.outsideMs,
        ...(node.ownMs === undefined ? {} : { ownMs: node.ownMs }),
        ...batchCell(node),
      })
      under(node.children)
      return
    }
    case 'host-record': {
      const { record } = node
      rows.push({
        kind: 'record',
        depth,
        runId,
        recordId: record.id,
        name: record.label,
        recordKind: record.kind,
        ...(record.stepIndex === undefined ? step : { stepIndex: record.stepIndex }),
        outcome: record.outcome ?? 'recorded',
        bad: record.outcome === 'failed',
        retries: 0,
        ...tokenCells(record.modelUsage?.usage),
        cost: { kind: 'host', cost: node.cost },
        ...spanCells(node.span),
        ...(node.overlapsSubRun === true ? { overlapsSubRun: true } : {}),
      })
      return
    }
    case 'sub-run': {
      const { report } = node
      rows.push(runRow(report, depth, report.runKind ?? 'started by this run'))
      addRun(rows, report, depth + 1)
      return
    }
    case 'cancelled-spend': {
      // It has no window of its own. It is drawn where the run ended.
      const at = run.span.endTs ?? run.span.startTs
      rows.push({
        kind: 'cancelled',
        depth,
        runId,
        name: 'cancelled request',
        outcome: 'cancelled',
        bad: true,
        retries: 0,
        ...tokenCells(node.usage),
        cost: { kind: 'figure', figure: node.cost },
        startTs: at,
        endTs: at,
      })
      return
    }
  }
}

/**
 * The row for a whole run: its outcome, every token it and the runs beneath
 * it used, its complete cost and its span.
 */
export function runRow(report: RunReport, depth: number, name: string): TraceRow {
  return {
    kind: 'run',
    depth,
    runId: String(report.runId),
    thing: { kind: 'run', runId: String(report.runId) },
    name,
    outcome: report.waitingOnToolCallId === undefined ? report.outcome : 'waiting',
    bad: report.outcome === 'failed' || report.outcome === 'cancelled',
    retries: 0,
    ...tokenCells(addTokens(report.tokens.modelCalls, report.tokens.hostRecords)),
    cost: { kind: 'rollup', cost: report.cost },
    ...spanCells(report.span),
  }
}

/** Where a stretch of time sits on the axis, as percentages of the axis's length. */
export interface Span {
  readonly left: number
  readonly width: number
}

/**
 * Places a stretch on an axis. A stretch too short to see still gets a sliver,
 * so a 3 ms tool call in a 40 second run stays visible as a mark.
 */
export function spanOn(
  axis: { readonly startTs: number; readonly endTs: number },
  startTs: number,
  endTs: number,
): Span {
  const length = Math.max(1, axis.endTs - axis.startTs)
  const left = Math.min(100, Math.max(0, ((startTs - axis.startTs) / length) * 100))
  const width = Math.max(0.6, ((Math.max(endTs, startTs) - startTs) / length) * 100)
  return { left, width: Math.min(width, 100 - left) }
}

/**
 * A check's outcome as the trace shows it. A retry says whether the step ran
 * again or which fallback the loop used.
 */
function retryOutcome(
  verdict: string,
  retry: { readonly outcome: string; readonly applied?: string } | undefined,
): string {
  if (verdict !== 'retry' || retry === undefined) return verdict
  if (retry.outcome === 'retried') return 'retry · asked again'
  return `retry · fell back to ${retry.applied ?? '?'}`
}

/** A tool row's place in its batch, when it ran in one. */
function batchCell(node: Extract<ReportNode, { kind: 'tool-call' }>): Pick<TraceRow, 'batch'> {
  if (node.batch === undefined) return {}
  const index = node.batch.toolCallIds.indexOf(node.toolCallId)
  if (index < 0) return {}
  return {
    batch: { index, size: node.batch.toolCallIds.length, concurrency: node.batch.concurrency },
  }
}
