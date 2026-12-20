/**
 * Every event a conversation ever recorded, merged into one list in the order
 * they happened: the conversation's own stream (messages appended, branches
 * cut, the path moved) plus each run's stream (steps, model calls, tool calls).
 *
 * This is the record itself, not a projection of it. The tree, the current
 * path and every message body are folds over these same events — `message.appended`
 * carries the message node as its payload — so a view that walks this list is
 * looking at the source rather than at something rebuilt from it.
 */

import { BRANCH_CREATED, MESSAGE_APPENDED, type MessageNode } from '@rrharvey/whorl/conversation'
import type { RunId } from '@rrharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl/log'
import {
  type CostFigure,
  type HostRecordsProvider,
  type MetricsTotals,
  type ModelPrice,
} from '@rrharvey/whorl/metrics'
import { totalUp } from '@rrharvey/whorl/metrics/advanced'
import { CONTEXT_ASSEMBLED, readStream, type NormalizedUsage } from '@rrharvey/whorl/run'
import { metricsOf, type CostOptions, type ReadStream } from './cost.js'
import {
  buildRunReports,
  readHostRecords,
  rootReports,
  summarizeConversation,
  type ConversationReport,
  type HostRecordsState,
  type ReportRunInput,
  type RunReport,
} from './report.js'
import {
  envelopeOf,
  inStartOrder,
  listRuns,
  traceOf,
  type EventEnvelope,
  type RunListing,
} from './runs.js'

/**
 * One event on a conversation's timeline.
 *
 * @advanced
 */
export interface TimelineEvent {
  /** The event's own id. Other events point at it as their cause. */
  readonly id: string
  /** Its position in its own stream. Unique with `runId`, not on its own. */
  readonly seq: number
  readonly ts: number
  readonly type: string
  /** Absent on the conversation's own events, set on every run's. */
  readonly runId?: RunId
  /**
   * The run whose work produced this conversation event — the assistant
   * message a run appended, the tool result it wrote back.
   *
   * A conversation event never carries a run id of its own: a message can be
   * appended with no run in flight at all, so the schema refuses to pretend
   * otherwise. What it carries instead is `causedBy`, pointing at the run
   * event that led to it, and following that pointer is what fills this in.
   * Absent on anything a person did directly.
   */
  readonly causedByRunId?: RunId
  /**
   * The step a run event belongs to. A conversation event carries the step of
   * the run event that caused it, so the reply a model call wrote can be found
   * from that call.
   */
  readonly stepIndex?: number
  /** The step's id, on a run event that belongs to a step. A host keys its own records by it. */
  readonly stepId?: string
  readonly toolCallId?: string
  readonly name?: string
  readonly durationMs?: number
  /** The message a `message.appended` created, or the node a branch was cut at. */
  readonly nodeId?: string
  readonly parentNodeId?: string
  readonly role?: string
  /** The event's own payload, verbatim. */
  readonly payload: unknown
  /** Who the event is from and which rules read it. */
  readonly envelope: EventEnvelope
}

/**
 * One run in a conversation timeline, with the report the dev tools show for it.
 *
 * @stable
 */
export interface TimelineRun extends RunListing {
  /**
   * Which run this is, counting from 1 in the order the conversation recorded
   * them. A run id says nothing to a reader; "run 3" does, and it stays the
   * same number whichever branch is being looked at.
   */
  readonly sequence: number
  /**
   * The message this run read from — the `headNodeId` its first
   * `context.assembled` recorded. It is what ties a run to a place in the
   * tree without guessing from timestamps.
   */
  readonly headNodeId?: string
  readonly stepCount: number
  readonly modelCalls: number
  readonly toolCalls: number
  /**
   * What this run spent: its tokens and, under a price sheet, its cost. It
   * counts the run's own model calls and leaves out the runs inside it, such
   * as a compaction, because each of those has a line of its own.
   */
  readonly metrics: MetricsTotals
}

/**
 * What one model call spent, priced on its own.
 *
 * A call is named by the event that closed it: `seq` is that event's place in
 * the run's stream, so `runId` and `seq` together find its row in `events`.
 *
 * @advanced
 */
export interface TimelineModelCall {
  readonly runId: RunId
  readonly seq: number
  readonly providerId?: string
  readonly model?: string
  /** The token counts the provider reported. Absent when it reported none. */
  readonly usage?: NormalizedUsage
  /** The call's cost with a figure per usage field, or the reason it has no price. */
  readonly cost: CostFigure
  /**
   * The price sheet's rates for this call's provider and model, per million
   * tokens. Absent when no sheet was given or the sheet has no entry for them.
   */
  readonly rates?: ModelPrice
  /** Request sent to response closed, retries and their waits included. */
  readonly latencyMs?: number
  readonly retryCount?: number
  /** Time spent waiting between attempts. It sits inside `latencyMs`. */
  readonly retryWaitMs?: number
  /**
   * Request sent to the first token. It counts from `model.request.started`,
   * so retries and their waits are inside it.
   */
  readonly ttftMs?: number
  readonly outputTokensPerSecond?: number
}

/**
 * Everything that happened in a conversation, in order: its events, its runs
 * and each model call's cost.
 *
 * @advanced
 */
export interface ConversationTimeline {
  readonly events: readonly TimelineEvent[]
  readonly runs: readonly TimelineRun[]
  /** Every model call in the conversation, each priced on its own, in no promised order. */
  readonly calls: readonly TimelineModelCall[]
  /** The price sheet the figures came from. Absent when the server was given none. */
  readonly priceSheet?: { readonly version: string; readonly currency: string }
  /** What the whole conversation spent, on every branch, runs inside runs included. */
  readonly metrics: MetricsTotals
  /**
   * One report for each run that no other run started, in the order the runs
   * started. A run beneath another, such as a compaction, sits inside its
   * parent's report. Each is the same report `GET /runs/:id/report` answers
   * with, so the web UI reads complete cost and time without a request per run.
   */
  readonly reports?: readonly RunReport[]
  /** Whether the host's records were read into the reports. */
  readonly hostRecords?: HostRecordsState
  /**
   * The whole conversation added up: a row for each of `reports`, the
   * conversation's cost and time, and where the money went. The same object
   * `GET /conversations/:id/report` answers with.
   */
  readonly report?: ConversationReport
}

/**
 * What `conversationTimeline` takes beyond the cost options.
 *
 * @internal
 */
export interface TimelineOptions extends CostOptions {
  /** Where the host's records come from. Without one the reports hold none. */
  readonly hostRecords?: HostRecordsProvider
}

/**
 * The conversation's stream and every run's stream, merged and ordered by time.
 *
 * Each run carries what it cost, and so do the conversation and each model
 * call. All three come from the events this function reads anyway, so a screen that shows cost beside
 * every run makes one request for all of them. Without `options.prices`, every
 * figure reads as unpriced and the tokens still count.
 *
 * It also builds the report of every run no other run started, from the same
 * streams and rows, with the host's records from `options.hostRecords`. A
 * provider that throws does not fail the timeline. The reports then hold no
 * records, and `hostRecords` says the read failed. `report` adds those reports
 * up for the whole conversation, the same object `conversationReport` answers.
 *
 * @internal
 */
export async function conversationTimeline(
  driver: StorageDriver,
  scope: ConversationScope,
  options: TimelineOptions = {},
): Promise<ConversationTimeline> {
  const [conversationEvents, listings] = await Promise.all([
    readStream(driver, { scope: 'conversation', ...scope }),
    listRuns(driver, scope),
  ])

  // Numbered by when each run started.
  const ordered = inStartOrder(listings)

  const events: TimelineEvent[] = []
  // Which run wrote each run event, so a conversation event that names one as
  // its cause can be traced back to the run behind it.
  const runOfEvent = new Map<string, RunId>()
  // The step each run event was written in, for the same lookup.
  const stepOfEvent = new Map<string, number>()

  const streams: ReadStream[] = [
    { stream: { scope: 'conversation', ...scope }, events: conversationEvents },
  ]
  const runs: Omit<TimelineRun, 'metrics'>[] = []
  const reportInputs: ReportRunInput[] = []
  for (const [index, listing] of ordered.entries()) {
    const stream = { scope: 'run', ...scope, runId: listing.runId } as const
    // One run at a time, the same reason `listRuns` gives for its own walk:
    // a conversation holds few of them.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const runEvents = await readStream(driver, stream)
    streams.push({ stream, events: runEvents })
    reportInputs.push({ listing, events: runEvents })
    const trace = traceOf(listing.runId, runEvents)
    let headNodeId: string | undefined
    for (const entry of trace.entries) {
      if (headNodeId === undefined && entry.type === CONTEXT_ASSEMBLED) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a context.assembled payload records the node it read from
        headNodeId = (entry.payload as { readonly headNodeId?: string }).headNodeId
      }
      runOfEvent.set(entry.id, listing.runId)
      if (entry.stepIndex !== undefined) stepOfEvent.set(entry.id, entry.stepIndex)
      events.push({ ...entry, runId: listing.runId })
    }
    runs.push({
      ...listing,
      sequence: index + 1,
      ...(headNodeId === undefined ? {} : { headNodeId }),
      stepCount: trace.stepCount,
      modelCalls: trace.modelCalls,
      toolCalls: trace.toolCalls,
    })
  }

  const known = new Map(runs.map((run) => [String(run.runId), run.runId] as const))
  for (const event of conversationEvents) {
    const cause =
      (event.causedBy === undefined ? undefined : runOfEvent.get(event.causedBy)) ??
      namedRun(event.payload, known)
    const step = event.causedBy === undefined ? undefined : stepOfEvent.get(event.causedBy)
    events.push(
      Object.assign(
        {
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          type: event.type,
          payload: event.payload,
          envelope: envelopeOf(event),
        },
        treeFields(event.type, event.payload),
        cause === undefined ? {} : { causedByRunId: cause },
        step === undefined ? {} : { stepIndex: step },
      ),
    )
  }

  events.sort(byTime)
  const prices = options.prices === undefined ? {} : { prices: options.prices }
  const [records, host] = await Promise.all([
    metricsOf(driver, streams, prices),
    readHostRecords(
      options.hostRecords,
      scope,
      ordered.map((listing) => listing.runId),
    ),
  ])
  const reports = rootReports(
    reportInputs,
    buildRunReports({
      runs: reportInputs,
      conversationEvents,
      metrics: records,
      hostRecords: host.records,
      ...prices,
    }),
  )
  const report = summarizeConversation({
    runs: reportInputs,
    conversationEvents,
    roots: reports,
    hostRecords: host.state,
    ...prices,
  })
  const calls: TimelineModelCall[] = []
  for (const record of records) {
    if (record.kind !== 'model-call' || record.runId === undefined) continue
    const rates =
      record.providerId === undefined || record.model === undefined
        ? undefined
        : options.prices?.priceFor(record.providerId, record.model)
    calls.push({
      runId: record.runId,
      seq: record.seq,
      ...(record.providerId === undefined ? {} : { providerId: record.providerId }),
      ...(record.model === undefined ? {} : { model: record.model }),
      ...(record.usage === undefined ? {} : { usage: record.usage }),
      cost: record.cost,
      ...(rates === undefined ? {} : { rates }),
      ...(record.latencyMs === undefined ? {} : { latencyMs: record.latencyMs }),
      ...(record.retryCount === undefined ? {} : { retryCount: record.retryCount }),
      ...(record.retryWaitMs === undefined ? {} : { retryWaitMs: record.retryWaitMs }),
      ...(record.ttftMs === undefined ? {} : { ttftMs: record.ttftMs }),
      ...(record.outputTokensPerSecond === undefined
        ? {}
        : { outputTokensPerSecond: record.outputTokensPerSecond }),
    })
  }
  return {
    events,
    calls,
    ...(options.prices === undefined
      ? {}
      : { priceSheet: { version: options.prices.version, currency: options.prices.currency } }),
    runs: runs.map((run) =>
      Object.assign(run, {
        metrics: totalUp(records, { runId: run.runId, includeSubRuns: false }),
      }),
    ),
    metrics: totalUp(records),
    reports,
    hostRecords: host.state,
    report,
  }
}

/**
 * Time first. Where two events share a millisecond, the conversation's own
 * comes first — a run starts because a message landed, never the other way
 * round — and two events from one stream stay in the order that stream wrote
 * them.
 */
function byTime(a: TimelineEvent, b: TimelineEvent): number {
  if (a.ts !== b.ts) return a.ts - b.ts
  if (streamOf(a) !== streamOf(b)) return streamOf(a) < streamOf(b) ? -1 : 1
  return a.seq - b.seq
}

/** The conversation's own stream sorts before any run's. */
function streamOf(event: TimelineEvent): string {
  return event.runId ?? ''
}

/**
 * A run a conversation event names in its own payload, like the status changes
 * a run's progress writes. Only a run this conversation actually recorded
 * counts, so a stray string can never pass for one.
 */
function namedRun(payload: unknown, known: ReadonlyMap<string, RunId>): RunId | undefined {
  if (typeof payload !== 'object' || payload === null || !('runId' in payload)) return undefined
  const named = payload.runId
  return typeof named === 'string' ? known.get(named) : undefined
}

/** What a conversation event says about the tree, pulled out of its payload. */
function treeFields(
  type: string,
  payload: unknown,
): { nodeId?: string; parentNodeId?: string; role?: string } {
  if (type === MESSAGE_APPENDED) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is the node it appended
    const node = payload as MessageNode
    return {
      nodeId: node.nodeId,
      ...(node.parentNodeId === undefined ? {} : { parentNodeId: node.parentNodeId }),
      role: node.role,
    }
  }
  if (type === BRANCH_CREATED) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a branch.created payload records the node it cut at
    const branch = payload as { readonly fromNodeId: string }
    return { nodeId: branch.fromNodeId }
  }
  return {}
}
