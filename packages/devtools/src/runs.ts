/**
 * Listing recorded runs, and folding one run's stream into a trace a view can
 * walk in order — the diagnostics shape, minus sampling: which steps ran,
 * which model calls and tool calls they made, how long each took, what each
 * one's outcome was.
 *
 * `listRuns` is `@rharvey/whorl/eval`'s `listRecordedRuns`, which already reads
 * exactly this — one record per run stream, the same walk fixture loading
 * makes. Nothing here duplicates that walk.
 */

import type { DurableEvent, Initiator, RunId, ToolCallId } from '@rharvey/whorl/events'
import type { Actor } from '@rharvey/whorl/events/advanced'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import { type RecordedRun, type RunOutcome } from '@rharvey/whorl/eval'
import { listRecordedRuns } from '@rharvey/whorl/eval/advanced'
import {
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  reconcile,
  readStream,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type ToolCallRequestedPayload,
} from '@rharvey/whorl/run'
import { summarizeContent, type ContentSummary } from './shape.js'

/**
 * One run in a list: when it started and ended, its kind, agent and outcome.
 *
 * @stable
 */
export interface RunListing extends RecordedRun {
  readonly startedAt?: number
  readonly endedAt?: number
  /** Off the run's `run.started`: `conversation` or `eval`. */
  readonly runKind?: string
  /** Off the run's `run.started`: the agent that ran, when the host named one. */
  readonly agent?: string
}

/**
 * Every run recorded in a conversation, the order `listRecordedRuns` lists their streams in.
 *
 * @internal
 */
export async function listRuns(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<readonly RunListing[]> {
  const recorded = await listRecordedRuns(driver, scope)
  const listings: RunListing[] = []
  for (const run of recorded) {
    // One run's stream at a time — a conversation holds few runs, the same
    // reasoning `listRecordedRuns` itself gives for its own walk.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, { scope: 'run', ...scope, runId: run.runId })
    const startedAt = events[0]?.ts
    const endedAt = events.at(-1)?.ts
    const started = events.find((event) => event.type === RUN_STARTED)
    const runKind = stringField(started, 'runKind')
    const agent = stringField(started, 'agent')
    listings.push({
      ...run,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(runKind === undefined ? {} : { runKind }),
      ...(agent === undefined ? {} : { agent }),
    })
  }
  return listings
}

/**
 * The runs in the order they started. A run whose stream recorded no window
 * keeps the place `listRuns` gave it. The timeline numbers runs in this order,
 * and so does the conversation report, so "run 3" names the same run in both.
 */
export function inStartOrder(listings: readonly RunListing[]): readonly RunListing[] {
  return listings.toSorted((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

/** A string field off an event's payload, or undefined when it has none. */
function stringField(
  event: { readonly payload: unknown } | undefined,
  name: string,
): string | undefined {
  const payload = event?.payload
  if (typeof payload !== 'object' || payload === null) return undefined
  const value: unknown = Reflect.get(payload, name)
  return typeof value === 'string' ? value : undefined
}

/**
 * One entry in a run's trace, in the order it was written.
 *
 * @advanced
 */
export interface TraceEntry {
  /** The event's own id. Other events point at it as their cause. */
  readonly id: string
  readonly seq: number
  readonly ts: number
  readonly type: string
  /** Which step this event belongs to, once a `step.started` has been seen. */
  readonly stepIndex?: number
  /**
   * The step's id, as the event recorded it. A host keys its own records of
   * work inside the step, such as a guardrail's model call, by this id.
   */
  readonly stepId?: string
  readonly toolCallId?: string
  /** The tool name, filled in from that call's own `tool.call.requested`. */
  readonly name?: string
  readonly durationMs?: number
  /** The event's own payload, verbatim. Content parts show as recorded. */
  readonly payload: unknown
  readonly envelope: EventEnvelope
}

/**
 * The envelope fields an event carries beside its payload that say who it is
 * from and which rules read it. The ids that place an event, such as `seq`,
 * `runId` and `toolCallId`, sit on the event itself.
 *
 * @advanced
 */
export interface EventEnvelope {
  /** Envelope version. */
  readonly ev: number
  /** Payload schema version. */
  readonly v: number
  readonly traceId: string
  readonly tenantId: string
  readonly initiator: Initiator
  readonly principal: string
  /** The event that led to this one. */
  readonly causedBy?: string
  /** Who resolved a suspended call. */
  readonly fulfilledBy?: Actor
  /** On a run beneath another, the run that started it. */
  readonly parentRunId?: string
}

/** An event's envelope fields, read off the stored event. */
export function envelopeOf(event: DurableEvent): EventEnvelope {
  return {
    ev: event.ev,
    v: event.v,
    traceId: event.traceId,
    tenantId: event.tenantId,
    initiator: event.initiator,
    principal: event.principal,
    ...(event.causedBy === undefined ? {} : { causedBy: event.causedBy }),
    ...(event.fulfilledBy === undefined ? {} : { fulfilledBy: event.fulfilledBy }),
    ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
  }
}

/**
 * Everything a run did, in order, with counts of steps, model calls and tool calls.
 *
 * @advanced
 */
export interface RunTrace {
  readonly runId: RunId
  readonly outcome: RunOutcome
  readonly entries: readonly TraceEntry[]
  readonly stepCount: number
  readonly modelCalls: number
  readonly toolCalls: number
  readonly totalMs?: number
}

/**
 * A run's stream, folded into an ordered trace with a duration on every call that has one.
 *
 * @internal
 */
export async function runTrace(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
): Promise<RunTrace> {
  return traceOf(runId, await readStream(driver, { scope: 'run', ...scope, runId }))
}

/** Folds a run's events, already read, into its trace. */
export function traceOf(runId: RunId, events: readonly DurableEvent[]): RunTrace {
  const toolNames = new Map<string, string>()
  let stepIndex: number | undefined
  let modelRequestAt: number | undefined
  let modelCalls = 0
  let toolCalls = 0
  const entries: TraceEntry[] = []

  for (const event of events) {
    if (event.type === STEP_STARTED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      stepIndex = (event.payload as { readonly stepIndex: number }).stepIndex
    }
    if (event.type === TOOL_CALL_REQUESTED && event.toolCallId !== undefined) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      toolNames.set(event.toolCallId, (event.payload as { readonly name: string }).name)
    }
    if (event.type === TOOL_CALL_STARTED) toolCalls += 1
    if (event.type === MODEL_REQUEST_STARTED) {
      modelRequestAt = event.ts
      modelCalls += 1
    }

    const name = event.toolCallId === undefined ? undefined : toolNames.get(event.toolCallId)
    const durationMs = durationOf(event, modelRequestAt)
    if (event.type === MODEL_RESPONSE_COMPLETED || event.type === MODEL_RESPONSE_FAILED) {
      modelRequestAt = undefined
    }

    entries.push({
      id: event.id,
      seq: event.seq,
      ts: event.ts,
      type: event.type,
      ...(stepIndex === undefined ? {} : { stepIndex }),
      ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
      ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }),
      ...(name === undefined ? {} : { name }),
      ...(durationMs === undefined ? {} : { durationMs }),
      payload: event.payload,
      envelope: envelopeOf(event),
    })
  }

  const outcome = outcomeOfTrace(events)
  const first = events[0]?.ts
  const last = events.at(-1)?.ts
  return {
    runId,
    outcome,
    entries,
    stepCount: entries.filter((entry) => entry.type === STEP_STARTED).length,
    modelCalls,
    toolCalls,
    ...(first === undefined || last === undefined ? {} : { totalMs: last - first }),
  }
}

/**
 * A client-side tool call a run is waiting on.
 *
 * @advanced
 */
export interface SuspendedCallView {
  readonly toolCallId: ToolCallId
  readonly name: string
  readonly arguments: ContentSummary
  /**
   * Whether the tool changes something, from the call's intent record. A call
   * waiting for approval has not started, so it has no intent record, and
   * this is left out.
   */
  readonly effectful?: boolean
  /** What the run waits for: a client-side tool's `result`, or a person's `approval`. */
  readonly waitingFor: 'result' | 'approval'
}

/**
 * What a run is waiting on right now, or `undefined` if it is not suspended.
 *
 * `reconcile` is the same fold `resumeTurn` itself runs before it will act —
 * reading it here is what lets a screen show "waiting on this call" instead
 * of only finding out by trying to answer it and being told no. The
 * arguments come off the call's own `tool.call.requested`, summarized the
 * same way every other content this package shows is, so nothing here reveals
 * a secret the tags already say to drop.
 *
 * @internal
 */
export async function suspendedCall(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
): Promise<SuspendedCallView | undefined> {
  const events = await readStream(driver, { scope: 'run', ...scope, runId })
  const state = reconcile(runId, events)
  if (state.pausedToolCallId === undefined) return undefined

  const waitingFor = state.pausedFor ?? 'result'
  const dangling = state.dangling.find((call) => call.toolCallId === state.pausedToolCallId)
  if (waitingFor === 'result' && dangling === undefined) return undefined

  const requested = events.find(
    (event) => event.type === TOOL_CALL_REQUESTED && event.toolCallId === state.pausedToolCallId,
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a tool.call.requested payload is this shape
  const payload = requested?.payload as ToolCallRequestedPayload | undefined
  if (payload === undefined) return undefined

  return {
    toolCallId: state.pausedToolCallId,
    name: dangling?.name ?? payload.name,
    arguments: summarizeContent(payload.arguments),
    ...(dangling === undefined ? {} : { effectful: dangling.effectful }),
    waitingFor,
  }
}

function durationOf(
  event: { readonly type: string; readonly ts: number; readonly payload: unknown },
  modelRequestAt: number | undefined,
): number | undefined {
  if (event.type === TOOL_CALL_COMPLETED || event.type === TOOL_CALL_FAILED) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return (event.payload as { readonly durationMs?: number }).durationMs
  }
  if (
    (event.type === MODEL_RESPONSE_COMPLETED || event.type === MODEL_RESPONSE_FAILED) &&
    modelRequestAt !== undefined
  ) {
    return event.ts - modelRequestAt
  }
  return undefined
}

function outcomeOfTrace(events: readonly { readonly type: string }[]): RunOutcome {
  for (const event of events) {
    if (event.type === RUN_COMPLETED) return 'completed'
    if (event.type === RUN_FAILED) return 'failed'
    if (event.type === RUN_CANCELLED) return 'cancelled'
  }
  return 'unfinished'
}

// Re-exported so a caller filtering `TraceEntry.type` does not have to reach
// into `@rharvey/whorl/run` to know what a step or run boundary is called.
export {
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
}
