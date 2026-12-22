/**
 * One report for a run: how long it took, where the time went, and what it
 * cost in full.
 *
 * The report joins three sources that each hold part of the answer. The run's
 * own stream says when each step, model call, reply check and tool call
 * started and ended. The metrics rows say what each model call cost. The
 * host's records say what each tool spent on outside calls. The report puts
 * all three into one tree, with every run the run started nested where it ran.
 *
 * Two rules shape the numbers. Cost adds up the tree, so a run's total holds
 * its own model calls, its host records, and every run beneath it. Time
 * nests, so a host record's time sits inside its tool call and a run beneath
 * another sits inside its parent's step. Nested time is never added twice. The time
 * split gives each millisecond of the run to the innermost thing that held
 * it, so its buckets add up exactly to the run's elapsed time.
 *
 * `buildRunReports` is pure. It works over streams and rows a caller already
 * read. `runReport` reads them and builds one report.
 */

import type { DurableEvent, RunId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import type { RunOutcome } from '@rharvey/whorl/eval'
import {
  priceHostRecord,
  priceUsage,
  type CostFigure,
  type HostCost,
  type HostRecord,
  type HostRecordsProvider,
  type MetricsRecord,
  type MetricsTotals,
  type ModelCallMetrics,
  type ModelPrice,
  type PriceSheet,
} from '@rharvey/whorl/metrics'
import { totalUp, type TokenSums } from '@rharvey/whorl/metrics/advanced'
import {
  CONTEXT_ASSEMBLED,
  CONTEXT_COMPACTED,
  GUARDRAIL_EVALUATED,
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  readStream,
  RUN_PAUSED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type NormalizedUsage,
  type StopReason,
} from '@rharvey/whorl/run'
import { metricsOf, type ReadStream } from './cost.js'
import { runsBeneath } from './host-records.js'
import { inStartOrder, listRuns, type RunListing } from './runs.js'

/**
 * When something started and ended. An open span has no end and is never timed against the wall clock.
 *
 * @advanced
 */
export interface Span {
  readonly startTs: number
  readonly endTs?: number
  readonly tookMs?: number
}

/**
 * What a run, a tool call or a conversation cost, with the parts that add up
 * to it and the gaps that keep it from being a bill.
 *
 * @advanced
 */
export interface CostRollup {
  /**
   * In the price sheet's currency. Absent with no price sheet, and when
   * nothing beneath was priced or stated in that currency.
   */
  readonly total?: {
    readonly currency: string
    readonly amount: number
    readonly priceSheetVersions: readonly string[]
  }
  /** These add up to `total.amount`. */
  readonly parts: {
    /** This run's own model calls, and a cancelled run's partial spend. */
    readonly modelCalls: number
    /** Host records the price sheet priced. */
    readonly hostRecords: number
    /** Amounts the host stated, when the total is in US dollars. */
    readonly hostStated: number
    /** Every run beneath this one, their records included. */
    readonly subRuns: number
  }
  /** Stated amounts in a currency the total is not in. Never added to it. */
  readonly apart: readonly {
    readonly currency: string
    readonly amount: number
    readonly records: number
  }[]
  /** Model calls that used tokens the sheet could not price, here and beneath. */
  readonly unpricedModelCalls: number
  /** Model calls that may have been billed and have no usage: abandoned requests, and failed calls that streamed output. Here and beneath. */
  readonly unmeteredModelCalls: number
  /** Host records by how they were costed, here and beneath. */
  readonly hostRecords: {
    readonly priced: number
    readonly stated: number
    readonly unpriced: number
    /** Records that carried nothing to price. They still have their time. */
    readonly uncosted: number
  }
  /**
   * False when anything went unpriced or unmetered, or `apart` holds an
   * amount. The total is then a floor, not a bill.
   */
  readonly complete: boolean
}

/**
 * One line in a step of a run report: the time before the request, a model
 * call, a tool call, or a run beneath it.
 *
 * @advanced
 */
export type ReportNode =
  | {
      /** Hooks, slot resolvers, step settings and assembly: everything before the request went out. */
      readonly kind: 'before-request'
      readonly span: Span
      /** How many messages assembly dropped, summarized or changed to fit. */
      readonly deviations: number
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'model-call'
      /** The `seq` of the event that closed the call. Absent while it is open. */
      readonly eventSeq?: number
      readonly span: Span
      readonly providerId?: string
      readonly model?: string
      readonly outcome: 'completed' | 'failed' | 'abandoned' | 'open'
      readonly stopReason?: StopReason
      readonly usage?: NormalizedUsage
      readonly cost: CostFigure
      readonly rates?: ModelPrice
      readonly retryCount?: number
      /** The delay the adapter planned between attempts. It sits inside the call's time. */
      readonly retryWaitMs?: number
      readonly ttftMs?: number
      readonly outputTokensPerSecond?: number
      readonly renderedBytes?: number
    }
  | {
      /** The host's check of the step's final text. */
      readonly kind: 'guardrail'
      readonly span: Span
      readonly guardrailId: string
      readonly verdict: string
      /** On the verdict `retry`: what the loop did with it, as the event states. */
      readonly retry?: GuardrailRetryNote
      /** Set when the check judged the text a tool's result offered to end the turn with. */
      readonly fromToolCall?: string
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'tool-call'
      readonly toolCallId: string
      readonly name: string
      readonly span: Span
      readonly outcome: 'completed' | 'failed' | 'denied' | 'expired' | 'open'
      readonly isError?: boolean
      /**
       * Who answered. `client` means the span is the wait on a client. `system`
       * means no handler ran, as in a replay, so the call has no host records.
       */
      readonly fulfilledBy?: 'tool' | 'client' | 'system'
      /** On a call a replay answered: the recorded call that stood in for it. */
      readonly fixture?: { readonly sourceRunId: string; readonly sourceToolCallId: string }
      /** Set when the call ran at the same time as other calls of its step. */
      readonly batch?: ToolBatchNote
      /** Time its host records cover inside the call, overlaps counted once. */
      readonly outsideMs: number
      /** The handler's own time: the call's time less its records and any run beneath it. */
      readonly ownMs?: number
      readonly cost: CostRollup
      readonly children: readonly ReportNode[]
    }
  | {
      readonly kind: 'host-record'
      readonly record: HostRecord
      readonly span: Span
      readonly cost: HostCost
      /**
       * Set when the record carries a cost and a run beneath this one ran
       * inside its window. Whorl already counts that run, so a record of the
       * same work would count it twice.
       */
      readonly overlapsSubRun?: true
    }
  | { readonly kind: 'sub-run'; readonly report: RunReport }
  | {
      /** What a cancelled run had spent on the request it interrupted. */
      readonly kind: 'cancelled-spend'
      readonly usage?: NormalizedUsage
      readonly cost: CostFigure
    }

/**
 * The calls of one step that ran at the same time, as `tool.call.started` states them.
 *
 * @advanced
 */
export interface ToolBatchNote {
  /** Every call in the batch, in the order the model asked for them. */
  readonly toolCallIds: readonly string[]
  /** How many of them could run at once. */
  readonly concurrency: number
}

/**
 * Time spent on one kind of work, and how much of it a host record covers.
 *
 * @advanced
 */
export interface TimeBucket {
  readonly ms: number
  /** The part of `ms` a host record covered. */
  readonly hostRecordMs?: number
}

/**
 * Where a run's time went: elapsed, active, and each kind of work.
 *
 * @advanced
 */
export interface TimeSplit {
  /** First event to last. */
  readonly elapsedMs: number
  /** Elapsed less `clientWait`. */
  readonly activeMs: number
  /** The run has not ended. */
  readonly open: boolean
  /** Each millisecond goes to the innermost thing that held it. They add up to `elapsedMs`. */
  readonly buckets: {
    readonly beforeRequest: TimeBucket
    readonly modelCalls: TimeBucket & { readonly retryWaitMs: number }
    readonly guardrail: TimeBucket
    /** Handlers the host ran. */
    readonly tools: TimeBucket
    /** Paused for a client-side tool's result, or for a person's approval of a call. */
    readonly clientWait: TimeBucket
    readonly subRuns: TimeBucket
    /** Event writes and anything no span covered. */
    readonly other: TimeBucket
  }
}

/**
 * Counts over this run's own events, not the runs beneath it.
 *
 * @advanced
 */
export interface RunSignals {
  readonly steps: number
  /** Run start to the first token of its first model call. */
  readonly firstTokenMs?: number
  /** Cache-read tokens over all request tokens. */
  readonly cacheReadShare?: number
  /** The rendered request's size, one entry for each step that sent one. */
  readonly requestBytesByStep: readonly number[]
  readonly stopReasons: Readonly<Record<string, number>>
  readonly missedToolCalls: number
  readonly retries: number
  readonly retryWaitMs: number
  readonly tools: {
    /** Calls the tool answered with an error result. */
    readonly errors: number
    readonly failed: number
    readonly denied: number
    readonly expired: number
    /** Calls answered with no handler run, as in a replay. */
    readonly notRun: number
  }
  readonly guardrailVerdicts: Readonly<Record<string, number>>
  /**
   * Retries guardrails asked for. `retried` counts the ones the loop ran,
   * each one more model call. `fallbacks` counts the ones it could not run
   * and answered with the guardrail's fallback.
   */
  readonly guardrailRetries: { readonly retried: number; readonly fallbacks: number }
  /**
   * The calls that ran at the same time as others of their step. Absent when
   * every call ran alone.
   */
  readonly toolBatches?: {
    readonly batches: number
    readonly calls: number
    /** The time the batches took, start of the first call to end of the last. */
    readonly wallMs: number
    /** The calls' own times added up, less `wallMs`: what running them one by one would have added. */
    readonly savedMs: number
  }
  readonly deviations: Readonly<Record<string, number>>
  readonly compactions: number
  readonly outputTokensPerSecond?: number
  readonly slowest?: {
    readonly kind: 'model-call' | 'tool-call'
    readonly name: string
    readonly ms: number
  }
}

/**
 * Where the money and time went, by model, by tool and by kind of host record.
 *
 * @advanced
 */
export interface Breakdown {
  readonly byModel: readonly {
    readonly providerId: string
    readonly model: string
    /** `run` for whorl's own model calls, `host-record` for calls a host recorded. */
    readonly source: 'run' | 'host-record'
    readonly calls: number
    readonly usage: TokenSums
    readonly amount?: number
    readonly unpriced: number
  }[]
  readonly byTool: readonly {
    readonly name: string
    readonly calls: number
    /** Calls that failed or answered with an error result. */
    readonly errors: number
    readonly ms: number
    readonly hostRecords: number
    readonly amount?: number
  }[]
  readonly byHostRecordKind: readonly {
    readonly kind: string
    readonly records: number
    readonly ms: number
    readonly amount?: number
    readonly unpriced: number
  }[]
}

/**
 * One step of a run report, with its time and the lines inside it.
 *
 * @advanced
 */
export interface ReportStep {
  readonly stepIndex: number
  readonly span: Span
  readonly outcome: 'completed' | 'failed' | 'open'
  readonly children: readonly ReportNode[]
}

/**
 * One run's time and cost, with its steps and every run beneath it.
 *
 * @advanced
 */
export interface RunReport {
  readonly runId: RunId
  readonly parentRunId?: RunId
  readonly runKind?: string
  readonly agent?: string
  readonly outcome: RunOutcome
  /** The tool call the run is paused on: one that waits for a client's result or for approval. */
  readonly waitingOnToolCallId?: string
  readonly span: Span
  /** This run and every run beneath it. */
  readonly cost: CostRollup
  /** Token counts over this run and every run beneath it. */
  readonly tokens: { readonly modelCalls: TokenSums; readonly hostRecords: TokenSums }
  readonly time: TimeSplit
  readonly signals: RunSignals
  /** Over this run and every run beneath it. */
  readonly breakdown: Breakdown
  readonly steps: readonly ReportStep[]
  /** Records and runs beneath that fit no step, and a cancelled run's partial spend. */
  readonly loose: readonly ReportNode[]
}

/**
 * Whether the host's records were read, so a missing figure never looks like a zero.
 *
 * @advanced
 */
export type HostRecordsState =
  | { readonly state: 'none' }
  | { readonly state: 'read'; readonly records: number }
  | { readonly state: 'failed'; readonly message: string }

/**
 * What `GET /runs/:id/report` and `whorl runs report` answer with.
 *
 * @advanced
 */
export interface RunReportAnswer {
  readonly report: RunReport
  readonly hostRecords: HostRecordsState
  /** The price sheet the figures came from. Absent when none was given. */
  readonly priceSheet?: { readonly version: string; readonly currency: string }
}

/**
 * One row of the conversation report: a run no other run started, with everything beneath it.
 *
 * @advanced
 */
export interface ConversationRunRow {
  readonly runId: RunId
  /** The run's number in the conversation, the same one the timeline gives it. */
  readonly sequence: number
  readonly outcome: RunOutcome
  readonly span: Span
  /** This run and every run beneath it. */
  readonly cost: CostRollup
  readonly elapsedMs: number
  readonly activeMs: number
}

/**
 * The whole conversation added up, from the reports of the runs no other run
 * started. A run beneath another sits inside its parent's row, so nothing is
 * counted twice.
 *
 * @advanced
 */
export interface ConversationReport {
  /** In the order the runs started. */
  readonly runs: readonly ConversationRunRow[]
  /** The conversation's first event to its last, on every stream. */
  readonly wallMs: number
  /** Each row's elapsed time, added up. Time between runs is not in it. */
  readonly runMs: number
  /** Each row's active time, added up: elapsed less the waits on a client. */
  readonly activeMs: number
  /** Every row's cost added up. Its parts add up the rows' parts. */
  readonly cost: CostRollup
  /**
   * Every row's breakdown, merged. In `byTool`, a tool call's amount holds
   * any run beneath it, and that run's own tool calls have rows too. So the
   * tool amounts can add up to more than the total.
   */
  readonly breakdown: Breakdown
  readonly hostRecords: HostRecordsState
  /** The price sheet the figures came from. Absent when none was given. */
  readonly priceSheet?: { readonly version: string; readonly currency: string }
}

/**
 * One run's stream, already read, beside its listing.
 *
 * @internal
 */
export interface ReportRunInput {
  readonly listing: RunListing
  readonly events: readonly DurableEvent[]
}

/**
 * Everything a run report is built from: the runs' events, the conversation's
 * events, the metrics rows and the host's records.
 *
 * @internal
 */
export interface ReportInput {
  readonly runs: readonly ReportRunInput[]
  /** The conversation's own stream. A suspended call's expiry is written there. */
  readonly conversationEvents: readonly DurableEvent[]
  /** The metrics rows for the same streams, as `metricsOf` folds them. */
  readonly metrics: readonly MetricsRecord[]
  readonly hostRecords: readonly HostRecord[]
  readonly prices?: PriceSheet
}

/**
 * The price sheet and the host's records to include in a run report.
 *
 * @advanced
 */
export interface RunReportOptions {
  readonly prices?: PriceSheet
  readonly hostRecords?: HostRecordsProvider
}

/**
 * Reads a run and every run beneath it, asks the host for their records, and
 * builds the run's report. Answers `undefined` when the conversation has no
 * such run.
 *
 * A provider that throws does not fail the report. The report comes back
 * without host records, and `hostRecords` says the read failed.
 *
 * @advanced
 */
export async function runReport(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: RunReportOptions = {},
): Promise<RunReportAnswer | undefined> {
  const listings = await listRuns(driver, scope)
  if (!listings.some((listing) => String(listing.runId) === String(runId))) return undefined
  const wanted = new Set(runsBeneath(listings, runId).map(String))

  // The conversation's stream is read for its expiries and never folded. Its
  // only metrics rows are tool-call rows, which the report does not use.
  const conversationEvents = await readStream(driver, { scope: 'conversation', ...scope })
  const streams: ReadStream[] = []
  const runs: ReportRunInput[] = []
  for (const listing of listings) {
    if (!wanted.has(String(listing.runId))) continue
    const stream = { scope: 'run', ...scope, runId: listing.runId } as const
    // One run at a time. A run has few runs beneath it.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, stream)
    streams.push({ stream, events })
    runs.push({ listing, events })
  }
  const metrics = await metricsOf(
    driver,
    streams,
    options.prices === undefined ? {} : { prices: options.prices },
  )

  const { records: hostRecords, state } = await readHostRecords(
    options.hostRecords,
    scope,
    runs.map((run) => run.listing.runId),
  )

  const reports = buildRunReports({
    runs,
    conversationEvents,
    metrics,
    hostRecords,
    ...(options.prices === undefined ? {} : { prices: options.prices }),
  })
  const report = reports.get(String(runId))
  if (report === undefined) return undefined
  return {
    report,
    hostRecords: state,
    ...(options.prices === undefined
      ? {}
      : { priceSheet: { version: options.prices.version, currency: options.prices.currency } }),
  }
}

/**
 * Reads every run in a conversation, asks the host for their records, and
 * adds the conversation up. A conversation with no runs gives an empty report.
 *
 * A provider that throws does not fail the report. The report comes back
 * without host records, and `hostRecords` says the read failed.
 *
 * @advanced
 */
export async function conversationReport(
  driver: StorageDriver,
  scope: ConversationScope,
  options: RunReportOptions = {},
): Promise<ConversationReport> {
  const [conversationEvents, listings] = await Promise.all([
    readStream(driver, { scope: 'conversation', ...scope }),
    listRuns(driver, scope),
  ])
  const streams: ReadStream[] = []
  const runs: ReportRunInput[] = []
  for (const listing of inStartOrder(listings)) {
    const stream = { scope: 'run', ...scope, runId: listing.runId } as const
    // One run at a time, the same reason `listRuns` gives for its own walk:
    // a conversation holds few of them.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, stream)
    streams.push({ stream, events })
    runs.push({ listing, events })
  }
  const prices = options.prices === undefined ? {} : { prices: options.prices }
  const [metrics, host] = await Promise.all([
    metricsOf(driver, streams, prices),
    readHostRecords(
      options.hostRecords,
      scope,
      runs.map((run) => run.listing.runId),
    ),
  ])
  const roots = rootReports(
    runs,
    buildRunReports({ runs, conversationEvents, metrics, hostRecords: host.records, ...prices }),
  )
  return summarizeConversation({
    runs,
    conversationEvents,
    roots,
    hostRecords: host.state,
    ...prices,
  })
}

/**
 * Adds up the reports of the runs no other run started. `runs` is every run
 * in the order they started, which gives each row its number. The conversation
 * report and the timeline both build it here, so the two answer alike.
 *
 * @internal
 */
export function summarizeConversation(input: {
  readonly runs: readonly ReportRunInput[]
  readonly conversationEvents: readonly DurableEvent[]
  readonly roots: readonly RunReport[]
  readonly hostRecords: HostRecordsState
  readonly prices?: PriceSheet
}): ConversationReport {
  const sequence = new Map(
    input.runs.map((run, index) => [String(run.listing.runId), index + 1] as const),
  )
  const rows = input.roots.map(
    (report): ConversationRunRow => ({
      runId: report.runId,
      sequence: sequence.get(String(report.runId)) ?? 0,
      outcome: report.outcome,
      span: report.span,
      cost: report.cost,
      elapsedMs: report.time.elapsedMs,
      activeMs: report.time.activeMs,
    }),
  )

  let first: number | undefined
  let last: number | undefined
  for (const events of [input.conversationEvents, ...input.runs.map((run) => run.events)]) {
    const start = events[0]?.ts
    const end = events.at(-1)?.ts
    if (start !== undefined && (first === undefined || start < first)) first = start
    if (end !== undefined && (last === undefined || end > last)) last = end
  }

  const sheet = input.prices
  return {
    runs: rows,
    wallMs: first === undefined || last === undefined ? 0 : last - first,
    runMs: sum(rows.map((row) => row.elapsedMs)),
    activeMs: sum(rows.map((row) => row.activeMs)),
    cost: addRollups(
      rows.map((row) => row.cost),
      sheet,
    ),
    breakdown: mergeBreakdowns(input.roots.map((report) => report.breakdown)),
    hostRecords: input.hostRecords,
    ...(sheet === undefined
      ? {}
      : { priceSheet: { version: sheet.version, currency: sheet.currency } }),
  }
}

/**
 * Adds rollups that sit side by side, such as the rows of a conversation.
 * `rollup` would count each one as a run beneath and put its whole amount in
 * `subRuns`. Here each part adds up the same part of every rollup, so the
 * parts still say where the money went.
 */
function addRollups(costs: readonly CostRollup[], sheet: PriceSheet | undefined): CostRollup {
  const added = rollup({ records: [], children: costs }, sheet)
  return {
    ...added,
    parts: {
      modelCalls: sum(costs.map((cost) => cost.parts.modelCalls)),
      hostRecords: sum(costs.map((cost) => cost.parts.hostRecords)),
      hostStated: sum(costs.map((cost) => cost.parts.hostStated)),
      subRuns: sum(costs.map((cost) => cost.parts.subRuns)),
    },
  }
}

/**
 * Asks the host for the records of the runs named, and says whether it could.
 *
 * With no provider the answer is no records and the state `none`. A provider
 * that throws gives no records and the state `failed` with its message, so
 * the report still comes back and a missing figure never reads as a zero.
 * The run report and the conversation timeline both read records through
 * this, so the two answer alike.
 *
 * @internal
 */
export async function readHostRecords(
  provider: HostRecordsProvider | undefined,
  scope: ConversationScope,
  runIds: readonly RunId[],
): Promise<{ readonly records: readonly HostRecord[]; readonly state: HostRecordsState }> {
  if (provider === undefined) return { records: [], state: { state: 'none' } }
  try {
    const records = runIds.length === 0 ? [] : await provider(scope, runIds)
    return { records, state: { state: 'read', records: records.length } }
  } catch (error) {
    return {
      records: [],
      state: { state: 'failed', message: error instanceof Error ? error.message : String(error) },
    }
  }
}

/**
 * The reports of the runs no other run in the conversation started, in the
 * order given. A run beneath another sits inside its parent's report, so these
 * are the reports whose costs add up to the conversation's without counting
 * anything twice.
 *
 * @internal
 */
export function rootReports(
  runs: readonly ReportRunInput[],
  reports: ReadonlyMap<string, RunReport>,
): readonly RunReport[] {
  const known = new Set(runs.map((run) => String(run.listing.runId)))
  const roots: RunReport[] = []
  for (const run of runs) {
    const parent = run.listing.parentRunId
    // A run that names itself as its parent is still a root. Nothing else
    // would hold it, and leaving it out would drop its cost.
    if (
      parent !== undefined &&
      known.has(String(parent)) &&
      String(parent) !== String(run.listing.runId)
    ) {
      continue
    }
    const report = reports.get(String(run.listing.runId))
    if (report !== undefined) roots.push(report)
  }
  return roots
}

/**
 * Builds a report for every run given, keyed by run id. A run beneath another
 * appears both under its own id and inside its parent's report.
 *
 * @internal
 */
export function buildRunReports(input: ReportInput): ReadonlyMap<string, RunReport> {
  const built = new Map<string, RunReport>()
  const byId = new Map(input.runs.map((run) => [String(run.listing.runId), run] as const))
  const childrenOf = new Map<string, ReportRunInput[]>()
  for (const run of input.runs) {
    const parent = run.listing.parentRunId
    // A run that names itself as its parent is not beneath itself. Nesting it
    // would put a second copy inside the first and count its cost twice.
    if (
      parent === undefined ||
      !byId.has(String(parent)) ||
      String(parent) === String(run.listing.runId)
    ) {
      continue
    }
    const list = childrenOf.get(String(parent))
    if (list === undefined) childrenOf.set(String(parent), [run])
    else list.push(run)
  }

  const build = (run: ReportRunInput, seen: ReadonlySet<string>): RunReport => {
    const id = String(run.listing.runId)
    const done = built.get(id)
    if (done !== undefined) return done
    const children = (childrenOf.get(id) ?? [])
      // A run that names itself, or a loop of parents, would never end.
      .filter((child) => !seen.has(String(child.listing.runId)))
      .map((child) => build(child, new Set([...seen, id])))
    const report = buildOne(run, children, input)
    built.set(id, report)
    return report
  }
  for (const run of input.runs) build(run, new Set())
  return built
}

// ---------------------------------------------------------------------------
// Building one run
// ---------------------------------------------------------------------------

interface Window {
  readonly start: number
  /** Undefined while open. */
  readonly end: number | undefined
}

interface BeforeBuild {
  readonly kind: 'before-request'
  start: number
  end: number | undefined
  deviations: number
  readonly records: HostRecord[]
  readonly subRuns: RunReport[]
}

interface ModelBuild {
  readonly kind: 'model-call'
  start: number
  end: number | undefined
  closeId?: string
  closeSeq?: number
  outcome: 'completed' | 'failed' | 'abandoned' | 'open'
  providerId?: string
  model?: string
  renderedBytes?: number
  firstTokenAt?: number
}

/**
 * What the loop did with a guardrail's retry. `retried` ran the step again
 * with the guardrail's note. `fallback` used the guardrail's fallback verdict,
 * named in `applied`, for the reason in `fallbackReason`.
 */
export interface GuardrailRetryNote {
  readonly outcome: string
  readonly fallbackReason?: string
  readonly applied?: string
}

interface GuardrailBuild {
  readonly kind: 'guardrail'
  start: number
  end: number
  readonly guardrailId: string
  readonly verdict: string
  readonly retry?: GuardrailRetryNote
  readonly fromToolCall?: string
  readonly records: HostRecord[]
  readonly subRuns: RunReport[]
}

interface ToolBuild {
  readonly kind: 'tool-call'
  readonly toolCallId: string
  name: string
  readonly requestedTs: number
  startedTs?: number
  start: number
  end: number | undefined
  outcome: 'completed' | 'failed' | 'denied' | 'expired' | 'open'
  isError?: boolean
  fulfilledBy?: 'tool' | 'client' | 'system'
  fixture?: { readonly sourceRunId: string; readonly sourceToolCallId: string }
  batch?: ToolBatchNote
  readonly records: HostRecord[]
  readonly subRuns: RunReport[]
}

type ItemBuild = BeforeBuild | ModelBuild | GuardrailBuild | ToolBuild

interface StepBuild {
  readonly stepIndex: number
  readonly start: number
  end: number | undefined
  outcome: 'completed' | 'failed' | 'open'
  readonly items: ItemBuild[]
}

/** When the step's last closed model call ended. */
function lastModelEnd(step: StepBuild): number | undefined {
  for (let index = step.items.length - 1; index >= 0; index -= 1) {
    const item = step.items[index]
    if (item?.kind === 'model-call' && item.end !== undefined) return item.end
  }
  return undefined
}

function buildOne(
  run: ReportRunInput,
  children: readonly RunReport[],
  input: ReportInput,
): RunReport {
  const { listing, events } = run
  const runId = listing.runId
  const sheet = input.prices
  const runStart = events[0]?.ts ?? listing.startedAt ?? 0
  const runEnd = events.at(-1)?.ts ?? runStart
  const ended =
    listing.outcome === 'completed' ||
    listing.outcome === 'failed' ||
    listing.outcome === 'cancelled'

  const steps: StepBuild[] = []
  const tools = new Map<string, ToolBuild>()
  const compactedChild = new Map<string, StepBuild>()
  const deviationKinds: Record<string, number> = {}
  const verdicts: Record<string, number> = {}
  let compactions = 0
  let missedToolCalls = 0
  let firstTokenAt: number | undefined
  let current: StepBuild | undefined
  let openModel: ModelBuild | undefined
  const approvalWaits: Window[] = []
  let approvalAskedTs: number | undefined

  for (const event of events) {
    const payload = event.payload
    // A run that waits for approval writes nothing until the wait is over, so
    // the wait runs from its `run.paused` to the run's next event.
    if (approvalAskedTs !== undefined) {
      approvalWaits.push({ start: approvalAskedTs, end: event.ts })
      approvalAskedTs = undefined
    }
    switch (event.type) {
      case STEP_STARTED: {
        current = {
          stepIndex: numberField(payload, 'stepIndex') ?? steps.length,
          start: event.ts,
          end: undefined,
          outcome: 'open',
          items: [],
        }
        current.items.push({
          kind: 'before-request',
          start: event.ts,
          end: undefined,
          deviations: 0,
          records: [],
          subRuns: [],
        })
        steps.push(current)
        break
      }
      case STEP_COMPLETED:
      case STEP_FAILED: {
        if (current === undefined) break
        current.end = event.ts
        current.outcome = event.type === STEP_COMPLETED ? 'completed' : 'failed'
        const before = current.items[0]
        if (before?.kind === 'before-request' && before.end === undefined) before.end = event.ts
        current = undefined
        break
      }
      case CONTEXT_ASSEMBLED: {
        const before = current?.items[0]
        const deviations = arrayField(payload, 'deviations')
        if (before?.kind === 'before-request') before.deviations += deviations.length
        for (const deviation of deviations) {
          const kind = stringField(deviation, 'kind') ?? 'unknown'
          deviationKinds[kind] = (deviationKinds[kind] ?? 0) + 1
        }
        break
      }
      case CONTEXT_COMPACTED: {
        compactions += 1
        const child = stringField(payload, 'runId')
        if (child !== undefined && current !== undefined) compactedChild.set(child, current)
        break
      }
      case MODEL_REQUEST_STARTED: {
        const before = current?.items[0]
        if (before?.kind === 'before-request' && before.end === undefined) before.end = event.ts
        const model: ModelBuild = {
          kind: 'model-call',
          start: event.ts,
          end: undefined,
          outcome: 'open',
        }
        const providerId = stringField(payload, 'providerId')
        const name = stringField(payload, 'model')
        const bytes = numberField(payload, 'renderedBytes')
        if (providerId !== undefined) model.providerId = providerId
        if (name !== undefined) model.model = name
        if (bytes !== undefined) model.renderedBytes = bytes
        current?.items.push(model)
        openModel = model
        break
      }
      case MODEL_RESPONSE_COMPLETED:
      case MODEL_RESPONSE_FAILED:
      case MODEL_REQUEST_ABANDONED: {
        if (openModel === undefined) break
        openModel.end = event.ts
        openModel.closeId = event.id
        openModel.closeSeq = event.seq
        openModel.outcome =
          event.type === MODEL_RESPONSE_COMPLETED
            ? 'completed'
            : event.type === MODEL_RESPONSE_FAILED
              ? 'failed'
              : 'abandoned'
        const first = numberField(payload, 'firstTokenAt')
        if (first !== undefined) {
          openModel.firstTokenAt = first
          firstTokenAt ??= first
        }
        if (event.type === MODEL_RESPONSE_COMPLETED && fieldOf(payload, 'missedToolCall')) {
          missedToolCalls += 1
        }
        openModel = undefined
        break
      }
      case GUARDRAIL_EVALUATED: {
        const verdict = stringField(payload, 'verdict') ?? 'unknown'
        verdicts[verdict] = (verdicts[verdict] ?? 0) + 1
        if (current === undefined) break
        // The check's own duration, when the event states it. Older logs say
        // nothing, so the check is then timed from the model's reply.
        const duration = numberField(payload, 'durationMs')
        const start =
          duration === undefined ? (lastModelEnd(current) ?? event.ts) : event.ts - duration
        const retry = retryNoteOf(fieldOf(payload, 'retry'))
        const fromToolCall =
          stringField(payload, 'subject') === 'ending'
            ? stringField(payload, 'fromToolCall')
            : undefined
        current.items.push({
          kind: 'guardrail',
          start,
          end: event.ts,
          guardrailId: stringField(payload, 'guardrailId') ?? 'unknown',
          verdict,
          ...(retry === undefined ? {} : { retry }),
          ...(fromToolCall === undefined ? {} : { fromToolCall }),
          records: [],
          subRuns: [],
        })
        break
      }
      case TOOL_CALL_REQUESTED: {
        if (event.toolCallId === undefined) break
        const tool: ToolBuild = {
          kind: 'tool-call',
          toolCallId: event.toolCallId,
          name: stringField(payload, 'name') ?? 'unknown',
          requestedTs: event.ts,
          start: event.ts,
          end: undefined,
          outcome: 'open',
          records: [],
          subRuns: [],
        }
        tools.set(event.toolCallId, tool)
        current?.items.push(tool)
        break
      }
      case TOOL_CALL_STARTED: {
        const tool = event.toolCallId === undefined ? undefined : tools.get(event.toolCallId)
        if (tool === undefined) break
        tool.startedTs = event.ts
        tool.start = event.ts
        const batch = batchOf(fieldOf(payload, 'batch'))
        if (batch !== undefined) tool.batch = batch
        break
      }
      case TOOL_CALL_COMPLETED:
      case TOOL_CALL_FAILED: {
        const tool = event.toolCallId === undefined ? undefined : tools.get(event.toolCallId)
        if (tool === undefined) break
        const duration = numberField(payload, 'durationMs')
        if (tool.batch !== undefined && tool.startedTs !== undefined && duration !== undefined) {
          // A batched call's outcome is written once every call of the batch
          // has finished, so its closing event can be stamped well after it
          // ended. Its started event is stamped as its handler began.
          tool.start = tool.startedTs
          tool.end = tool.startedTs + duration
        } else {
          tool.end = event.ts
          // The call's own duration, measured where it ran. The started event
          // can be stamped well before the handler began, so the window is the
          // closing event less the duration.
          tool.start = duration === undefined ? tool.start : event.ts - duration
        }
        tool.outcome = event.type === TOOL_CALL_COMPLETED ? 'completed' : 'failed'
        if (event.type === TOOL_CALL_COMPLETED) tool.isError = fieldOf(payload, 'isError') === true
        const fulfilled = fieldOf(payload, 'fulfilledBy')
        const by = stringField(fulfilled, 'kind')
        if (by === 'tool' || by === 'client' || by === 'system') tool.fulfilledBy = by
        const fixture = fieldOf(fulfilled, 'fixture')
        const sourceRunId = stringField(fixture, 'sourceRunId')
        const sourceToolCallId = stringField(fixture, 'sourceToolCallId')
        if (sourceRunId !== undefined && sourceToolCallId !== undefined) {
          tool.fixture = { sourceRunId, sourceToolCallId }
        }
        break
      }
      case TOOL_CALL_DENIED: {
        const tool = event.toolCallId === undefined ? undefined : tools.get(event.toolCallId)
        if (tool === undefined) break
        tool.start = event.ts
        tool.end = event.ts
        tool.outcome = 'denied'
        break
      }
      case RUN_PAUSED: {
        if (stringField(payload, 'waitingFor') === 'approval') approvalAskedTs = event.ts
        break
      }
      default:
        break
    }
  }

  // A suspended call that ran out of time. The expiry is written on the
  // conversation's stream, then a `run.failed` on the run's own. The run's
  // stream holds both ends of the wait on one clock, so the window runs from
  // the call's start to the run's last event.
  //
  // An expiry in an older log names no call on its envelope. A run
  // waits on one call at a time, so that call is the run's one open call that
  // started.
  for (const event of input.conversationEvents) {
    if (event.type !== TOOL_CALL_EXPIRED) continue
    if (stringField(event.payload, 'runId') !== String(runId)) continue
    const tool =
      event.toolCallId === undefined
        ? [...tools.values()].find(
            (call) => call.outcome === 'open' && call.startedTs !== undefined,
          )
        : tools.get(event.toolCallId)
    if (tool === undefined || tool.outcome !== 'open') continue
    tool.outcome = 'expired'
    tool.fulfilledBy = 'client'
    tool.end = runEnd
  }

  // An open call is waiting on someone only when the run paused for it, and
  // `run.paused` names that call. A run still going, or one whose process died
  // mid-handler, has an open call too, and that time belongs to the handler.
  // A client-side call has started by then. A call that waits for approval has
  // not, and once approved the tool answers it and not the client.
  let waitingOnToolCallId: string | undefined
  const last = events.at(-1)
  if (!ended && last?.type === RUN_PAUSED && last.toolCallId !== undefined) {
    const tool = tools.get(last.toolCallId)
    if (tool?.outcome === 'open') {
      waitingOnToolCallId = tool.toolCallId
      if (stringField(last.payload, 'waitingFor') !== 'approval') tool.fulfilledBy = 'client'
    }
  }

  // --- Runs beneath this one, placed where they ran ---
  const loose: ReportNode[] = []
  const stepByIndex = new Map(steps.map((step) => [step.stepIndex, step] as const))
  for (const child of children) {
    const compacting = compactedChild.get(String(child.runId))
    const before = compacting?.items[0]
    if (before?.kind === 'before-request') {
      before.subRuns.push(child)
      continue
    }
    const holder = innermostHolding(
      steps,
      child.span.startTs,
      runEnd,
      (item) => item.kind === 'tool-call' || item.kind === 'before-request',
    )
    // Calls that ran at the same time all hold the run's start, and nothing on
    // the run names the call that started it, so it stays loose.
    const shared =
      holder?.kind === 'tool-call' && toolCallsHolding(steps, child.span.startTs, runEnd) > 1
    if (holder !== undefined && holder.kind !== 'model-call' && !shared) holder.subRuns.push(child)
    else loose.push({ kind: 'sub-run', report: child })
  }

  // --- The host's records of this run ---
  const ownRecords = input.hostRecords.filter((record) => String(record.runId) === String(runId))
  for (const record of ownRecords) {
    const tool = record.toolCallId === undefined ? undefined : tools.get(record.toolCallId)
    if (tool !== undefined) {
      tool.records.push(record)
      continue
    }
    const step = record.stepIndex === undefined ? undefined : stepByIndex.get(record.stepIndex)
    const holder =
      step === undefined
        ? undefined
        : innermostHolding([step], record.ts, runEnd, (item) => item.kind !== 'model-call')
    // A record that names no call, made while calls ran at the same time, could
    // belong to any of them, so it stays loose.
    const shared =
      step !== undefined &&
      holder?.kind === 'tool-call' &&
      toolCallsHolding([step], record.ts, runEnd) > 1
    if (holder !== undefined && holder.kind !== 'model-call' && !shared) holder.records.push(record)
    else loose.push(recordNode(record, sheet, runEnd, []))
  }

  // A cancelled run's partial spend has its own metrics row.
  const ownRows = input.metrics.filter((row) => String(row.runId) === String(runId))
  for (const row of ownRows) {
    if (row.kind !== 'run' || row.cost === undefined) continue
    loose.push({
      kind: 'cancelled-spend',
      ...(row.usage === undefined ? {} : { usage: row.usage }),
      cost: row.cost,
    })
  }

  // --- Time: every millisecond to the innermost span that held it ---
  const modelRows = new Map<string, ModelCallMetrics>()
  for (const row of ownRows) if (row.kind === 'model-call') modelRows.set(String(row.id), row)
  const time = splitTime({
    runStart,
    runEnd,
    open: !ended,
    steps,
    loose,
    approvalWaits,
    retryWaitMs: sum([...modelRows.values()].map((row) => row.retryWaitMs ?? 0)),
  })

  // --- Assemble the tree ---
  const reportSteps: ReportStep[] = steps.map((step) => ({
    stepIndex: step.stepIndex,
    span: span(step.start, step.end),
    outcome: step.outcome,
    children: step.items.map((item) => nodeOf(item, modelRows, sheet, runEnd, time.toolTimes)),
  }))

  const ownTotals = totalUp(input.metrics, { runId, includeSubRuns: false })
  const subtreeTotals = totalUp(input.metrics, { runId })
  const ownPriced = ownRecords.map((record) => priceHostRecord(record, sheet))
  const cost = rollup(
    { model: ownTotals, records: ownPriced, children: children.map((child) => child.cost) },
    sheet,
  )

  const toolNodes = reportSteps.flatMap((step) =>
    step.children.filter(
      (node): node is Extract<ReportNode, { kind: 'tool-call' }> => node.kind === 'tool-call',
    ),
  )
  const modelNodes = reportSteps.flatMap((step) =>
    step.children.filter(
      (node): node is Extract<ReportNode, { kind: 'model-call' }> => node.kind === 'model-call',
    ),
  )

  return {
    runId,
    ...(listing.parentRunId === undefined ? {} : { parentRunId: listing.parentRunId }),
    ...(listing.runKind === undefined ? {} : { runKind: listing.runKind }),
    ...(listing.agent === undefined ? {} : { agent: listing.agent }),
    outcome: listing.outcome,
    ...(waitingOnToolCallId === undefined ? {} : { waitingOnToolCallId }),
    span: span(runStart, ended ? runEnd : undefined),
    cost,
    tokens: {
      modelCalls: tokensOf(subtreeTotals),
      hostRecords: addTokens(
        recordTokens(ownRecords),
        ...children.map((child) => child.tokens.hostRecords),
      ),
    },
    time: time.split,
    signals: signalsOf({
      runStart,
      steps: reportSteps,
      ownTotals,
      modelRows: [...modelRows.values()],
      modelNodes,
      toolNodes,
      verdicts,
      deviationKinds,
      compactions,
      missedToolCalls,
      firstTokenAt,
    }),
    breakdown: mergeBreakdowns([
      ownBreakdown(
        [...modelRows.values()],
        toolNodes,
        ownRecords.map((record, index) => ({
          record,
          cost: ownPriced[index] ?? { basis: 'none' },
        })),
        sheet,
      ),
      ...children.map((child) => child.breakdown),
    ]),
    steps: reportSteps,
    loose,
  }
}

/** The innermost item of these steps whose window holds `ts`, among the kinds `accept` allows. */
function innermostHolding(
  steps: readonly StepBuild[],
  ts: number,
  runEnd: number,
  accept: (item: ItemBuild) => boolean,
): ItemBuild | undefined {
  let found: ItemBuild | undefined
  for (const step of steps) {
    for (const item of step.items) {
      if (!accept(item)) continue
      const end = item.end ?? runEnd
      // Later items sit inside or after earlier ones, so the last match is the innermost.
      if (item.start <= ts && ts <= end) found = item
    }
  }
  return found
}

/** How many tool calls of these steps held `ts`. More than one means they ran at the same time. */
function toolCallsHolding(steps: readonly StepBuild[], ts: number, runEnd: number): number {
  let count = 0
  for (const step of steps) {
    for (const item of step.items) {
      if (item.kind === 'tool-call' && item.start <= ts && ts <= (item.end ?? runEnd)) count += 1
    }
  }
  return count
}

function span(start: number, end: number | undefined): Span {
  return end === undefined
    ? { startTs: start }
    : { startTs: start, endTs: end, tookMs: Math.max(0, end - start) }
}

function recordNode(
  record: HostRecord,
  sheet: PriceSheet | undefined,
  runEnd: number,
  subRuns: readonly RunReport[],
): ReportNode {
  const cost = priceHostRecord(record, sheet)
  const end = record.endedTs ?? (record.outcome === 'running' ? undefined : record.ts)
  const recordEnd = end ?? runEnd
  const overlaps =
    cost.basis !== 'none' &&
    subRuns.some(
      (child) =>
        child.span.startTs < recordEnd && (child.span.endTs ?? child.span.startTs) > record.ts,
    )
  return {
    kind: 'host-record',
    record,
    span: span(record.ts, end),
    cost,
    ...(overlaps ? { overlapsSubRun: true as const } : {}),
  }
}

function nodeOf(
  item: ItemBuild,
  modelRows: ReadonlyMap<string, ModelCallMetrics>,
  sheet: PriceSheet | undefined,
  runEnd: number,
  toolTimes: ReadonlyMap<string, { outsideMs: number; ownMs: number }>,
): ReportNode {
  const nested = (records: readonly HostRecord[], subRuns: readonly RunReport[]): ReportNode[] =>
    [
      ...records.map((record) => recordNode(record, sheet, runEnd, subRuns)),
      ...subRuns.map((report): ReportNode => ({ kind: 'sub-run', report })),
    ].toSorted((a, b) => startOf(a) - startOf(b))

  switch (item.kind) {
    case 'before-request':
      return {
        kind: 'before-request',
        span: span(item.start, item.end),
        deviations: item.deviations,
        children: nested(item.records, item.subRuns),
      }
    case 'guardrail':
      return {
        kind: 'guardrail',
        span: span(item.start, item.end),
        guardrailId: item.guardrailId,
        verdict: item.verdict,
        ...(item.retry === undefined ? {} : { retry: item.retry }),
        ...(item.fromToolCall === undefined ? {} : { fromToolCall: item.fromToolCall }),
        children: nested(item.records, item.subRuns),
      }
    case 'model-call': {
      const row = item.closeId === undefined ? undefined : modelRows.get(item.closeId)
      const providerId = row?.providerId ?? item.providerId
      const model = row?.model ?? item.model
      const rates =
        providerId === undefined || model === undefined
          ? undefined
          : sheet?.priceFor(providerId, model)
      const cost: CostFigure =
        row?.cost ??
        (sheet === undefined
          ? { state: 'unpriced', reason: 'no-price-sheet' }
          : { state: 'unpriced', reason: 'no-usage', priceSheetVersion: sheet.version })
      return {
        kind: 'model-call',
        ...(item.closeSeq === undefined ? {} : { eventSeq: item.closeSeq }),
        span: span(item.start, item.end),
        ...(providerId === undefined ? {} : { providerId }),
        ...(model === undefined ? {} : { model }),
        outcome: item.outcome,
        ...(row?.stopReason === undefined ? {} : { stopReason: row.stopReason }),
        ...(row?.usage === undefined ? {} : { usage: row.usage }),
        cost,
        ...(rates === undefined ? {} : { rates }),
        ...(row?.retryCount === undefined ? {} : { retryCount: row.retryCount }),
        ...(row?.retryWaitMs === undefined ? {} : { retryWaitMs: row.retryWaitMs }),
        ...(row?.ttftMs === undefined ? {} : { ttftMs: row.ttftMs }),
        ...(row?.outputTokensPerSecond === undefined
          ? {}
          : { outputTokensPerSecond: row.outputTokensPerSecond }),
        ...(item.renderedBytes === undefined ? {} : { renderedBytes: item.renderedBytes }),
      }
    }
    default: {
      // A tool call, the one kind left.
      const times = toolTimes.get(item.toolCallId) ?? { outsideMs: 0, ownMs: 0 }
      const tookSpan = span(item.start, item.end)
      return {
        kind: 'tool-call',
        toolCallId: item.toolCallId,
        name: item.name,
        span: tookSpan,
        outcome: item.outcome,
        ...(item.isError === undefined ? {} : { isError: item.isError }),
        ...(item.fulfilledBy === undefined ? {} : { fulfilledBy: item.fulfilledBy }),
        ...(item.fixture === undefined ? {} : { fixture: item.fixture }),
        ...(item.batch === undefined ? {} : { batch: item.batch }),
        outsideMs: times.outsideMs,
        ...(tookSpan.tookMs === undefined ? {} : { ownMs: times.ownMs }),
        cost: rollup(
          {
            records: item.records.map((record) => priceHostRecord(record, sheet)),
            children: item.subRuns.map((child) => child.cost),
          },
          sheet,
        ),
        children: nested(item.records, item.subRuns),
      }
    }
  }
}

function startOf(node: ReportNode): number {
  if (node.kind === 'sub-run') return node.report.span.startTs
  if (node.kind === 'cancelled-spend') return Number.POSITIVE_INFINITY
  return node.span.startTs
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

type BucketName = Exclude<keyof TimeSplit['buckets'], 'other'>

interface Interval {
  readonly start: number
  readonly end: number
  readonly bucket: BucketName
  /** Only on a tool call. */
  readonly toolCallId?: string
}

/**
 * Which bucket wins where two spans of the same depth overlap. A tool call's
 * window is its closing event less its duration, so it can start a moment
 * before the reply check ended. A fixed order keeps the sum exact.
 */
const PRIORITY: readonly BucketName[] = [
  'guardrail',
  'modelCalls',
  'tools',
  'clientWait',
  'beforeRequest',
]

function splitTime(input: {
  readonly runStart: number
  readonly runEnd: number
  readonly open: boolean
  readonly steps: readonly StepBuild[]
  readonly loose: readonly ReportNode[]
  /** Each stretch the run was paused for a person's approval of a call. */
  readonly approvalWaits: readonly Window[]
  readonly retryWaitMs: number
}): {
  readonly split: TimeSplit
  readonly toolTimes: ReadonlyMap<string, { outsideMs: number; ownMs: number }>
} {
  const { runStart, runEnd } = input
  const clip = (start: number, end: number | undefined): Window => ({
    start: Math.min(Math.max(start, runStart), runEnd),
    end: Math.min(Math.max(end ?? runEnd, runStart), runEnd),
  })

  const spans: Interval[] = []
  const subRuns: Window[] = []
  const records: { readonly window: Window; readonly toolCallId?: string }[] = []
  const addRecords = (list: readonly HostRecord[], toolCallId?: string): void => {
    for (const record of list) {
      records.push({
        window: clip(record.ts, record.endedTs ?? record.ts),
        ...(toolCallId === undefined ? {} : { toolCallId }),
      })
    }
  }
  const addSubRuns = (list: readonly RunReport[]): void => {
    for (const child of list) subRuns.push(clip(child.span.startTs, child.span.endTs ?? runEnd))
  }

  for (const step of input.steps) {
    for (const item of step.items) {
      const window = clip(item.start, item.end)
      if (item.kind === 'model-call') {
        spans.push({ ...window, end: window.end ?? runEnd, bucket: 'modelCalls' })
        continue
      }
      addRecords(item.records, item.kind === 'tool-call' ? item.toolCallId : undefined)
      addSubRuns(item.subRuns)
      if (item.kind === 'before-request') {
        spans.push({ ...window, end: window.end ?? runEnd, bucket: 'beforeRequest' })
      } else if (item.kind === 'guardrail') {
        spans.push({ ...window, end: window.end ?? runEnd, bucket: 'guardrail' })
      } else if (
        item.startedTs !== undefined ||
        (item.outcome !== 'open' && item.outcome !== 'expired')
      ) {
        // A call that was asked for and never started held no time of its own.
        // It was waiting for approval, or behind a call that was.
        spans.push({
          ...window,
          end: window.end ?? runEnd,
          bucket: item.fulfilledBy === 'client' ? 'clientWait' : 'tools',
          toolCallId: item.toolCallId,
        })
      }
    }
  }
  for (const wait of input.approvalWaits) {
    const window = clip(wait.start, wait.end)
    spans.push({ ...window, end: window.end ?? runEnd, bucket: 'clientWait' })
  }
  for (const node of input.loose) {
    if (node.kind === 'sub-run') addSubRuns([node.report])
    if (node.kind === 'host-record') addRecords([node.record])
  }

  const cuts = new Set<number>([runStart, runEnd])
  for (const item of spans) cuts.add(item.start).add(item.end)
  for (const window of subRuns) cuts.add(window.start).add(window.end ?? runEnd)
  for (const { window } of records) cuts.add(window.start).add(window.end ?? runEnd)
  const points = [...cuts].toSorted((a, b) => a - b)

  const ms: Record<BucketName | 'other', number> = {
    beforeRequest: 0,
    modelCalls: 0,
    guardrail: 0,
    tools: 0,
    clientWait: 0,
    subRuns: 0,
    other: 0,
  }
  const recordMs: Record<BucketName | 'other', number> = { ...ms }
  const toolTimes = new Map<string, { outsideMs: number; ownMs: number }>()

  const covers = (window: Window, a: number, b: number): boolean =>
    window.start <= a && b <= (window.end ?? runEnd)

  for (let index = 0; index + 1 < points.length; index += 1) {
    const a = points[index] ?? runStart
    const b = points[index + 1] ?? runEnd
    const length = b - a
    if (length <= 0) continue
    const inSubRun = subRuns.some((window) => covers(window, a, b))
    const holding = spans.filter((item) => covers(item, a, b))
    const top = holding.toSorted(
      (x, y) => PRIORITY.indexOf(x.bucket) - PRIORITY.indexOf(y.bucket),
    )[0]
    const bucket: BucketName | 'other' = inSubRun ? 'subRuns' : (top?.bucket ?? 'other')
    ms[bucket] += length
    const recorded = records.some(({ window }) => covers(window, a, b))
    if (recorded) recordMs[bucket] += length

    for (const tool of holding) {
      if (tool.toolCallId === undefined) continue
      const times = toolTimes.get(tool.toolCallId) ?? { outsideMs: 0, ownMs: 0 }
      const ownRecord = records.some(
        (record) => record.toolCallId === tool.toolCallId && covers(record.window, a, b),
      )
      if (ownRecord) times.outsideMs += length
      else if (!inSubRun) times.ownMs += length
      toolTimes.set(tool.toolCallId, times)
    }
  }

  const bucket = (name: BucketName | 'other'): TimeBucket =>
    recordMs[name] > 0 ? { ms: ms[name], hostRecordMs: recordMs[name] } : { ms: ms[name] }
  const elapsedMs = runEnd - runStart
  return {
    split: {
      elapsedMs,
      activeMs: elapsedMs - ms.clientWait,
      open: input.open,
      buckets: {
        beforeRequest: bucket('beforeRequest'),
        modelCalls: { ...bucket('modelCalls'), retryWaitMs: input.retryWaitMs },
        guardrail: bucket('guardrail'),
        tools: bucket('tools'),
        clientWait: bucket('clientWait'),
        subRuns: bucket('subRuns'),
        other: bucket('other'),
      },
    },
    toolTimes,
  }
}

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------

/**
 * Adds one node's own figures to its children's totals.
 *
 * Built from flat lists: the node's own model calls, its own records, and the
 * totals of the runs directly beneath it. A run under a tool call is counted
 * once, in its parent run's `subRuns`, and never again through the tool call.
 */
function rollup(
  input: {
    readonly model?: MetricsTotals
    readonly records: readonly HostCost[]
    readonly children: readonly CostRollup[]
  },
  sheet: PriceSheet | undefined,
): CostRollup {
  const currency = sheet?.currency
  const versions = new Set<string>()
  let contributed = false

  let modelCalls = 0
  const modelCost = input.model?.cost
  if (modelCost !== undefined && modelCost.currency === currency) {
    modelCalls = modelCost.amount
    contributed = true
    for (const version of modelCost.priceSheetVersions) versions.add(version)
  }

  let hostRecords = 0
  let hostStated = 0
  const counts = { priced: 0, stated: 0, unpriced: 0, uncosted: 0 }
  const apart = new Map<string, { amount: number; records: number }>()
  const putApart = (key: string, amount: number, records: number): void => {
    const entry = apart.get(key) ?? { amount: 0, records: 0 }
    entry.amount += amount
    entry.records += records
    apart.set(key, entry)
  }
  for (const cost of input.records) {
    if (cost.basis === 'priced') {
      counts.priced += 1
      if (cost.figure.currency === currency) {
        hostRecords += cost.figure.amount
        contributed = true
        versions.add(cost.figure.priceSheetVersion)
      } else {
        putApart(cost.figure.currency, cost.figure.amount, 1)
      }
    } else if (cost.basis === 'stated') {
      counts.stated += 1
      // A stated amount is in US dollars. It joins only a total in dollars.
      if (currency === cost.currency) {
        hostStated += cost.amount
        contributed = true
      } else {
        putApart(cost.currency, cost.amount, 1)
      }
    } else if (cost.basis === 'unpriced') {
      counts.unpriced += 1
    } else {
      counts.uncosted += 1
    }
  }

  let subRuns = 0
  let unpricedModelCalls = input.model?.unpriced ?? 0
  let unmeteredModelCalls = input.model?.unmetered ?? 0
  for (const child of input.children) {
    if (child.total !== undefined && child.total.currency === currency) {
      subRuns += child.total.amount
      contributed = true
      for (const version of child.total.priceSheetVersions) versions.add(version)
    }
    for (const entry of child.apart) putApart(entry.currency, entry.amount, entry.records)
    unpricedModelCalls += child.unpricedModelCalls
    unmeteredModelCalls += child.unmeteredModelCalls
    counts.priced += child.hostRecords.priced
    counts.stated += child.hostRecords.stated
    counts.unpriced += child.hostRecords.unpriced
    counts.uncosted += child.hostRecords.uncosted
  }

  const apartList = [...apart.entries()].map(([key, entry]) => ({
    currency: key,
    amount: entry.amount,
    records: entry.records,
  }))
  return {
    ...(currency === undefined || !contributed
      ? {}
      : {
          total: {
            currency,
            amount: modelCalls + hostRecords + hostStated + subRuns,
            priceSheetVersions: [...versions].toSorted(),
          },
        }),
    parts: { modelCalls, hostRecords, hostStated, subRuns },
    apart: apartList,
    unpricedModelCalls,
    unmeteredModelCalls,
    hostRecords: counts,
    complete:
      unpricedModelCalls === 0 &&
      unmeteredModelCalls === 0 &&
      counts.unpriced === 0 &&
      apartList.length === 0,
  }
}

const NO_TOKENS: TokenSums = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
}

function tokensOf(totals: MetricsTotals): TokenSums {
  return {
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
  }
}

function usageTokens(usage: NormalizedUsage | undefined): TokenSums {
  if (usage === undefined) return NO_TOKENS
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
  }
}

function addTokens(...sums: readonly TokenSums[]): TokenSums {
  return sums.reduce(
    (total, next) => ({
      inputTokens: total.inputTokens + next.inputTokens,
      outputTokens: total.outputTokens + next.outputTokens,
      cacheReadTokens: total.cacheReadTokens + next.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens + next.cacheWriteTokens,
    }),
    NO_TOKENS,
  )
}

function recordTokens(records: readonly HostRecord[]): TokenSums {
  return addTokens(...records.map((record) => usageTokens(record.modelUsage?.usage)))
}

// ---------------------------------------------------------------------------
// Signals and breakdown
// ---------------------------------------------------------------------------

function signalsOf(input: {
  readonly runStart: number
  readonly steps: readonly ReportStep[]
  readonly ownTotals: MetricsTotals
  readonly modelRows: readonly ModelCallMetrics[]
  readonly modelNodes: readonly Extract<ReportNode, { kind: 'model-call' }>[]
  readonly toolNodes: readonly Extract<ReportNode, { kind: 'tool-call' }>[]
  readonly verdicts: Readonly<Record<string, number>>
  readonly deviationKinds: Readonly<Record<string, number>>
  readonly compactions: number
  readonly missedToolCalls: number
  readonly firstTokenAt: number | undefined
}): RunSignals {
  const totals = input.ownTotals
  const requestTokens = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens

  const stopReasons: Record<string, number> = {}
  let retries = 0
  let retryWaitMs = 0
  let outputTokens = 0
  let generatingSeconds = 0
  for (const row of input.modelRows) {
    if (row.stopReason !== undefined) {
      stopReasons[row.stopReason] = (stopReasons[row.stopReason] ?? 0) + 1
    }
    retries += row.retryCount ?? 0
    retryWaitMs += row.retryWaitMs ?? 0
    const rate = row.outputTokensPerSecond
    const out = row.usage?.outputTokens ?? 0
    if (rate !== undefined && rate > 0 && out > 0) {
      outputTokens += out
      generatingSeconds += out / rate
    }
  }

  const tools = { errors: 0, failed: 0, denied: 0, expired: 0, notRun: 0 }
  for (const tool of input.toolNodes) {
    if (tool.isError === true) tools.errors += 1
    if (tool.outcome === 'failed') tools.failed += 1
    if (tool.outcome === 'denied') tools.denied += 1
    if (tool.outcome === 'expired') tools.expired += 1
    if (tool.fulfilledBy === 'system') tools.notRun += 1
  }

  let slowest: RunSignals['slowest']
  for (const model of input.modelNodes) {
    const ms = model.span.tookMs
    if (ms !== undefined && (slowest === undefined || ms > slowest.ms)) {
      slowest = { kind: 'model-call', name: model.model ?? 'model', ms }
    }
  }
  for (const tool of input.toolNodes) {
    // A wait on a client is not a slow tool.
    if (tool.fulfilledBy === 'client') continue
    const ms = tool.span.tookMs
    if (ms !== undefined && (slowest === undefined || ms > slowest.ms)) {
      slowest = { kind: 'tool-call', name: tool.name, ms }
    }
  }

  const requestBytesByStep: number[] = []
  for (const step of input.steps) {
    const sent = step.children.find((node) => node.kind === 'model-call')
    if (sent?.kind === 'model-call' && sent.renderedBytes !== undefined) {
      requestBytesByStep.push(sent.renderedBytes)
    }
  }

  return {
    steps: input.steps.length,
    ...(input.firstTokenAt === undefined
      ? {}
      : { firstTokenMs: Math.max(0, input.firstTokenAt - input.runStart) }),
    ...(requestTokens === 0 ? {} : { cacheReadShare: totals.cacheReadTokens / requestTokens }),
    requestBytesByStep,
    stopReasons,
    missedToolCalls: input.missedToolCalls,
    retries,
    retryWaitMs,
    tools,
    guardrailVerdicts: input.verdicts,
    guardrailRetries: retriesOf(input.steps),
    ...batchesOf(input.toolNodes),
    deviations: input.deviationKinds,
    compactions: input.compactions,
    ...(generatingSeconds === 0 ? {} : { outputTokensPerSecond: outputTokens / generatingSeconds }),
    ...(slowest === undefined ? {} : { slowest }),
  }
}

type ModelRow = Breakdown['byModel'][number]
type ToolRow = Breakdown['byTool'][number]
type KindRow = Breakdown['byHostRecordKind'][number]

/** A host cost as an amount in the total's currency, or undefined when it adds nothing to it. */
function amountIn(cost: HostCost, currency: string | undefined): number | undefined {
  if (cost.basis === 'priced' && cost.figure.currency === currency) return cost.figure.amount
  if (cost.basis === 'stated' && cost.currency === currency) return cost.amount
  return undefined
}

function ownBreakdown(
  rows: readonly ModelCallMetrics[],
  toolNodes: readonly Extract<ReportNode, { kind: 'tool-call' }>[],
  records: readonly { readonly record: HostRecord; readonly cost: HostCost }[],
  sheet: PriceSheet | undefined,
): Breakdown {
  const currency = sheet?.currency
  const byModel: ModelRow[] = []
  for (const row of rows) {
    const amount =
      row.cost.state === 'priced' && row.cost.currency === currency ? row.cost.amount : undefined
    byModel.push({
      providerId: row.providerId ?? 'unknown',
      model: row.model ?? 'unknown',
      source: 'run',
      calls: 1,
      usage: usageTokens(row.usage),
      ...(amount === undefined ? {} : { amount }),
      unpriced: row.cost.state === 'unpriced' && row.usage !== undefined ? 1 : 0,
    })
  }
  for (const { record } of records) {
    const used = record.modelUsage
    if (used === undefined) continue
    const figure = priceUsage(used.usage, sheet, { providerId: used.providerId, model: used.model })
    byModel.push({
      providerId: used.providerId,
      model: used.model,
      source: 'host-record',
      calls: 1,
      usage: usageTokens(used.usage),
      ...(figure.state === 'priced' && figure.currency === currency
        ? { amount: figure.amount }
        : {}),
      unpriced: figure.state === 'unpriced' ? 1 : 0,
    })
  }

  const byTool: ToolRow[] = toolNodes.map((tool) => ({
    name: tool.name,
    calls: 1,
    errors: tool.isError === true || tool.outcome === 'failed' ? 1 : 0,
    ms: tool.span.tookMs ?? 0,
    hostRecords: tool.children.filter((node) => node.kind === 'host-record').length,
    ...(tool.cost.total === undefined ? {} : { amount: tool.cost.total.amount }),
  }))

  const byHostRecordKind: KindRow[] = records.map(({ record, cost }) => {
    const amount = amountIn(cost, currency)
    return {
      kind: record.kind,
      records: 1,
      ms: record.endedTs === undefined ? 0 : Math.max(0, record.endedTs - record.ts),
      ...(amount === undefined ? {} : { amount }),
      unpriced: cost.basis === 'unpriced' ? 1 : 0,
    }
  })

  return { byModel, byTool, byHostRecordKind }
}

/** Adds rows that share a key. An amount stays absent until some row has one. */
function mergeBreakdowns(parts: readonly Breakdown[]): Breakdown {
  const models = new Map<string, ModelRow>()
  const toolRows = new Map<string, ToolRow>()
  const kinds = new Map<string, KindRow>()
  for (const part of parts) {
    for (const row of part.byModel) {
      const key = `${row.source}\u0000${row.providerId}\u0000${row.model}`
      const have = models.get(key)
      models.set(
        key,
        have === undefined
          ? row
          : {
              ...have,
              calls: have.calls + row.calls,
              usage: addTokens(have.usage, row.usage),
              ...addAmount(have.amount, row.amount),
              unpriced: have.unpriced + row.unpriced,
            },
      )
    }
    for (const row of part.byTool) {
      const have = toolRows.get(row.name)
      toolRows.set(
        row.name,
        have === undefined
          ? row
          : {
              ...have,
              calls: have.calls + row.calls,
              errors: have.errors + row.errors,
              ms: have.ms + row.ms,
              hostRecords: have.hostRecords + row.hostRecords,
              ...addAmount(have.amount, row.amount),
            },
      )
    }
    for (const row of part.byHostRecordKind) {
      const have = kinds.get(row.kind)
      kinds.set(
        row.kind,
        have === undefined
          ? row
          : {
              ...have,
              records: have.records + row.records,
              ms: have.ms + row.ms,
              ...addAmount(have.amount, row.amount),
              unpriced: have.unpriced + row.unpriced,
            },
      )
    }
  }
  return {
    byModel: [...models.values()],
    byTool: [...toolRows.values()],
    byHostRecordKind: [...kinds.values()],
  }
}

function addAmount(a: number | undefined, b: number | undefined): { readonly amount?: number } {
  if (a === undefined && b === undefined) return {}
  return { amount: (a ?? 0) + (b ?? 0) }
}

// ---------------------------------------------------------------------------
// Reading payloads
// ---------------------------------------------------------------------------

function fieldOf(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  return Reflect.get(value, name)
}

/** The `retry` field of a `guardrail.evaluated`, or `undefined` when it has none with an outcome. */
function retryNoteOf(value: unknown): GuardrailRetryNote | undefined {
  const outcome = stringField(value, 'outcome')
  if (outcome === undefined) return undefined
  const fallbackReason = stringField(value, 'fallbackReason')
  const applied = stringField(value, 'applied')
  return {
    outcome,
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
    ...(applied === undefined ? {} : { applied }),
  }
}

/** How many guardrail retries the run's steps ran, and how many fell back. */
/** The batch a `tool.call.started` names, read defensively, or `undefined`. */
function batchOf(value: unknown): ToolBatchNote | undefined {
  const ids = fieldOf(value, 'toolCallIds')
  const concurrency = numberField(value, 'concurrency')
  if (!Array.isArray(ids) || concurrency === undefined) return undefined
  const toolCallIds = ids.filter((id): id is string => typeof id === 'string')
  return toolCallIds.length > 1 ? { toolCallIds, concurrency } : undefined
}

/**
 * How much the batches of this run saved, by step and first call. A batch's
 * wall time runs from its first call's start to its last call's end.
 */
function batchesOf(
  toolNodes: readonly Extract<ReportNode, { kind: 'tool-call' }>[],
): Pick<RunSignals, 'toolBatches'> {
  const batches = new Map<string, { start: number; end: number; ownMs: number; calls: number }>()
  for (const tool of toolNodes) {
    const key = tool.batch?.toolCallIds[0]
    const took = tool.span.tookMs
    if (key === undefined || took === undefined) continue
    const end = tool.span.startTs + took
    const batch = batches.get(key)
    if (batch === undefined) {
      batches.set(key, { start: tool.span.startTs, end, ownMs: took, calls: 1 })
      continue
    }
    batch.start = Math.min(batch.start, tool.span.startTs)
    batch.end = Math.max(batch.end, end)
    batch.ownMs += took
    batch.calls += 1
  }
  if (batches.size === 0) return {}
  let calls = 0
  let wallMs = 0
  let ownMs = 0
  for (const batch of batches.values()) {
    calls += batch.calls
    wallMs += batch.end - batch.start
    ownMs += batch.ownMs
  }
  return {
    toolBatches: { batches: batches.size, calls, wallMs, savedMs: Math.max(0, ownMs - wallMs) },
  }
}

function retriesOf(steps: readonly ReportStep[]): RunSignals['guardrailRetries'] {
  let retried = 0
  let fallbacks = 0
  for (const step of steps) {
    for (const item of step.children) {
      if (item.kind !== 'guardrail' || item.retry === undefined) continue
      if (item.retry.outcome === 'retried') retried += 1
      else if (item.retry.outcome === 'fallback') fallbacks += 1
    }
  }
  return { retried, fallbacks }
}

function stringField(value: unknown, name: string): string | undefined {
  const field = fieldOf(value, name)
  return typeof field === 'string' ? field : undefined
}

function numberField(value: unknown, name: string): number | undefined {
  const field = fieldOf(value, name)
  return typeof field === 'number' ? field : undefined
}

function arrayField(value: unknown, name: string): readonly unknown[] {
  const field = fieldOf(value, name)
  return Array.isArray(field) ? field : []
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}
