/**
 * The fold: durable events in, metrics rows out.
 *
 * This is the first reader in the codebase that has to remember anything.
 * Audit is one event in, one record out. Metrics is not — almost every number
 * it wants is the distance between two events, and the model a response has to
 * be priced against is not on the response at all. `model.response.completed`
 * carries neither `model` nor `providerId`; both are on
 * `model.request.started`. So the join is not a convenience. Without it a
 * response can be neither timed nor priced.
 *
 * **That state is rebuilt by reading, never by saving.** A restart that landed
 * between a request and its response would otherwise lose the pairing
 * silently — the kind of bug that passes every single-process test. So a fold
 * that opens a run stream still in flight starts reading at the beginning of
 * the stream rather than at its checkpoint, and re-derives what it lost.
 * Everything below the checkpoint is folded for its state and produces
 * nothing, because it was already made durable before the checkpoint passed it.
 *
 * A stream the reader has already finished skips all of that. The fold probes
 * one record ahead of its checkpoint first: nothing there means the run is over
 * and folded, and the stream costs exactly the one short read audit pays. That
 * matters because following a conversation discovers every run that ever ran,
 * and without the probe an old conversation would re-read its whole history on
 * every restart — a cost that grows with the conversation's age instead of with
 * the work left to do.
 *
 * The state itself is five fields, which is the argument for re-deriving it
 * rather than persisting it beside the checkpoint. One open step and one open
 * request at a time, because the loop runs one step at a time and one model
 * call per step. Nothing here grows with the length of the run.
 */

import type { DurableEvent } from '@rrharvey/whorl-events'
import type { StreamFold, StreamStart } from '@rrharvey/whorl-log'
import {
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  type EvalProvenance,
  type Failure,
  type MeteredSpend,
  type ModelRequestAbandonedPayload,
  type ModelRequestRetriedPayload,
  type ModelRequestStartedPayload,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type NormalizedUsage,
  type RunCancelledPayload,
  type RunCompletedPayload,
  type RunKind,
  type RunStartedPayload,
  type StepFailedPayload,
  type StepStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallExpiredPayload,
  type ToolCallFailedPayload,
} from '@rrharvey/whorl-run'
import { priceSpend, priceUsage, type PriceSheet } from './price.js'
import {
  METRICS_VERSION,
  type MetricsRecord,
  type MetricsRecordCommon,
  type ModelCallMetrics,
  type RunMetrics,
  type StepMetrics,
  type ToolCallMetrics,
  type UsageBasis,
} from './record.js'

/** What a host-supplied estimator is told about a partial it might fill in. */
export interface UsageEstimateInput {
  readonly providerId: string
  readonly model: string
  /**
   * How many deltas the interrupted response streamed. Absent on an abandoned
   * request, because the process that saw them is gone and no record says.
   */
  readonly deltaCount?: number
  readonly outcome: 'failed' | 'cancelled' | 'abandoned'
  /**
   * The request's size in bytes, off `model.request.started`. An abandoned
   * request has nothing else to go on, and input tokens grow with it.
   */
  readonly renderedBytes?: number
}

export interface MetricsFoldOptions {
  readonly reader: string
  /** No sheet means every figure reads `unpriced`. Tokens and timings land regardless. */
  readonly prices?: PriceSheet
  /**
   * Fills in usage a provider did not report, on an interrupted response.
   *
   * There is no default, on purpose. Tokens per delta vary by provider, by
   * model, and by whether reasoning was on, so a built-in guess would misbill
   * quietly — the same argument that keeps prices out of this package. Whatever
   * an estimator returns is marked `estimated` and never passed off as reported.
   */
  readonly estimateUsage?: (input: UsageEstimateInput) => NormalizedUsage | undefined
  /**
   * How far back a restart may re-read to rebuild a span it was part-way
   * through. Defaults to the start of the stream, which is where a run's own
   * span begins. A host with enormous runs can cap it; a span whose opening
   * falls outside the cap is reported absent rather than guessed.
   */
  readonly maxRewind?: number
}

/** Everything the fold carries between events. Five fields, all re-derivable. */
interface StreamSpans {
  runKind?: RunKind
  eval?: EvalProvenance
  runStartedAt?: number
  // Explicitly nullable rather than merely optional: these two are cleared when
  // their span closes, and `exactOptionalPropertyTypes` treats "absent" and
  // "set to undefined" as different things.
  openStep?: { readonly stepIndex: number; readonly at: number } | undefined
  openRequest?:
    | {
        readonly at: number
        readonly model: string
        readonly providerId: string
        readonly renderedBytes: number
        /** What a call outside the loop said it was for. */
        readonly purpose?: string
        /** Attempts retried so far, and the waiting they cost, off `model.request.retried`. */
        retries: number
        retryWaitMs: number
      }
    | undefined
}

/**
 * Builds the fold for one stream.
 *
 * Conversation streams get a stateless one. Metrics reads exactly one thing off
 * a conversation stream — `tool.call.expired`, which states `waitedMs` and
 * `timeoutMs` and needs no join — so there is nothing to rewind for.
 */
export async function createMetricsFold(
  start: StreamStart,
  options: MetricsFoldOptions,
): Promise<StreamFold<MetricsRecord>> {
  const spans: StreamSpans = {}
  const fold = (event: DurableEvent): readonly MetricsRecord[] => foldEvent(event, spans, options)

  if (start.stream.scope === 'conversation') return { fold }

  // One record past the checkpoint. Nothing there means this run is over and
  // already folded, so there is no open span to rebuild.
  const ahead = await start.driver.read(start.stream, start.checkpointSeq + 1, 1)
  if (ahead.length === 0 || start.signal.aborted) return { fold }

  const maxRewind = options.maxRewind ?? Number.POSITIVE_INFINITY
  const fromSeq = Math.max(1, start.checkpointSeq + 1 - maxRewind)

  // Records landing between that probe and the subscribe are not a hole: their
  // own opening event is above the checkpoint too, so the fold meets the span
  // open and pairs it live. The only openings it can miss are ones that already
  // existed when it looked, which is exactly what the probe detects.
  return { fromSeq, fold }
}

function foldEvent(
  event: DurableEvent,
  spans: StreamSpans,
  options: MetricsFoldOptions,
): readonly MetricsRecord[] {
  switch (event.type) {
    case RUN_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunStartedPayload
      spans.runStartedAt = event.ts
      spans.runKind = payload.runKind
      if (payload.eval !== undefined) spans.eval = payload.eval
      return []
    }

    case STEP_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as StepStartedPayload
      spans.openStep = { stepIndex: payload.stepIndex, at: event.ts }
      return []
    }

    case MODEL_REQUEST_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelRequestStartedPayload
      spans.openRequest = {
        at: event.ts,
        model: payload.model,
        providerId: payload.providerId,
        renderedBytes: payload.renderedBytes,
        // Read by name, like every field here. The request body beside it is
        // content, and a metrics row never holds content.
        ...(typeof payload.purpose === 'string' ? { purpose: payload.purpose } : {}),
        retries: 0,
        retryWaitMs: 0,
      }
      return []
    }

    case MODEL_REQUEST_RETRIED: {
      // No record of its own. The waits accumulate on the open span and land on
      // the model-call row, where they explain an inflated latency.
      if (spans.openRequest === undefined) return []
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelRequestRetriedPayload
      spans.openRequest.retries += 1
      spans.openRequest.retryWaitMs += payload.delayMs
      return []
    }

    case MODEL_RESPONSE_COMPLETED:
      return [modelCall(event, spans, options, 'completed')]

    case MODEL_RESPONSE_FAILED:
      return [modelCall(event, spans, options, 'failed')]

    case MODEL_REQUEST_ABANDONED:
      return [abandonedCall(event, spans, options)]

    case TOOL_CALL_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallCompletedPayload
      return [
        {
          ...common(event, spans, options.reader),
          kind: 'tool-call',
          outcome: 'completed',
          name: payload.name,
          toolCallId: requireToolCallId(event),
          durationMs: payload.durationMs,
          isError: payload.isError,
          fulfilledBy: payload.fulfilledBy.kind,
          ...spendOf(payload.spend, options),
        },
      ]
    }

    case TOOL_CALL_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallFailedPayload
      return [
        {
          ...common(event, spans, options.reader),
          kind: 'tool-call',
          outcome: 'failed',
          name: payload.name,
          toolCallId: requireToolCallId(event),
          durationMs: payload.durationMs,
          failureCode: payload.code,
          ...spendOf(payload.spend, options),
        },
      ]
    }

    case TOOL_CALL_EXPIRED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallExpiredPayload
      // Conversation-scoped, so the run it belonged to is on the payload rather
      // than the envelope — a suspension can outlive its run.
      return [
        {
          ...common(event, spans, options.reader),
          kind: 'tool-call',
          outcome: 'expired',
          name: payload.name,
          toolCallId: requireToolCallId(event),
          runId: payload.runId,
          waitedMs: payload.waitedMs,
          timeoutMs: payload.timeoutMs,
        },
      ]
    }

    case STEP_COMPLETED:
      return [step(event, spans, options.reader, 'completed')]

    case STEP_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as StepFailedPayload
      return [step(event, spans, options.reader, 'failed', payload.code)]
    }

    case RUN_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunCompletedPayload
      return [
        { ...runRow(event, spans, options.reader, 'completed'), stepCount: payload.stepCount },
      ]
    }

    case RUN_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as Failure
      return [{ ...runRow(event, spans, options.reader, 'failed'), failureCode: payload.code }]
    }

    case RUN_CANCELLED:
      return [cancelledRun(event, spans, options)]

    default:
      // `run.status.changed` lands here on purpose. It is a best-effort pointer
      // restating a run-stream fact, and metering a pointer would double-count.
      return []
  }
}

function modelCall(
  event: DurableEvent,
  spans: StreamSpans,
  options: MetricsFoldOptions,
  outcome: 'completed' | 'failed',
): ModelCallMetrics {
  const request = spans.openRequest
  spans.openRequest = undefined

  // Every field read by name. A spread here would put `parts` — model output —
  // into a metrics store.
  let completed: ModelResponseCompletedPayload | undefined
  let failed: ModelResponseFailedPayload | undefined
  if (outcome === 'completed') {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    completed = event.payload as ModelResponseCompletedPayload
  } else {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    failed = event.payload as ModelResponseFailedPayload
  }

  const deltaCount = completed?.deltaCount ?? failed?.deltaCount ?? 0
  const firstTokenAt = completed?.firstTokenAt ?? failed?.firstTokenAt
  const lastTokenAt = completed?.lastTokenAt ?? failed?.lastTokenAt
  const reported = completed?.usage?.normalized ?? failed?.usage?.normalized

  const { usage, usageBasis } = resolveUsage(reported, request, deltaCount, 'failed', options)
  const model = request === undefined ? undefined : { ...request }

  return {
    ...common(event, spans, options.reader),
    kind: 'model-call',
    outcome,
    ...(request === undefined
      ? {}
      : { providerId: request.providerId, model: request.model, requestedAt: request.at }),
    ...(request?.purpose === undefined ? {} : { purpose: request.purpose }),
    ...(request === undefined ? {} : { latencyMs: event.ts - request.at }),
    ...(request === undefined || request.retries === 0
      ? {}
      : { retryCount: request.retries, retryWaitMs: request.retryWaitMs }),
    ...(request === undefined || firstTokenAt === undefined
      ? {}
      : { ttftMs: firstTokenAt - request.at }),
    ...tokensPerSecond(usage, firstTokenAt, lastTokenAt),
    ...(completed === undefined ? {} : { stopReason: completed.stopReason }),
    ...(failed === undefined ? {} : { failureCode: failed.code }),
    deltaCount,
    ...(usage === undefined ? {} : { usage }),
    usageBasis,
    cost: priceUsage(usage, options.prices, model),
  }
}

/**
 * A request recovery closed after its process died.
 *
 * No latency, no time to first token, and no delta count. The closing event's
 * clock says when a later process noticed, which measures nothing about the
 * model, and the process that saw any deltas is gone. The row still names the
 * model, so a host estimator can fill in usage and the sheet can price it.
 * With no estimate it reads as `absent`, and the totals count it as
 * unmetered: spend that may have happened and that nobody can put a number on.
 */
function abandonedCall(
  event: DurableEvent,
  spans: StreamSpans,
  options: MetricsFoldOptions,
): ModelCallMetrics {
  const request = spans.openRequest
  spans.openRequest = undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const payload = event.payload as ModelRequestAbandonedPayload
  const { usage, usageBasis } = resolveUsage(undefined, request, undefined, 'abandoned', options)
  const model = request === undefined ? undefined : { ...request }
  return {
    ...common(event, spans, options.reader),
    kind: 'model-call',
    outcome: 'abandoned',
    ...(request === undefined
      ? {}
      : { providerId: request.providerId, model: request.model, requestedAt: request.at }),
    ...(request?.purpose === undefined ? {} : { purpose: request.purpose }),
    failureCode: payload.code,
    ...(usage === undefined ? {} : { usage }),
    usageBasis,
    cost: priceUsage(usage, options.prices, model),
  }
}

function cancelledRun(
  event: DurableEvent,
  spans: StreamSpans,
  options: MetricsFoldOptions,
): RunMetrics {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const payload = event.payload as RunCancelledPayload
  const request = spans.openRequest
  spans.openRequest = undefined

  // Priced against the request that was still open, because a cancellation
  // names no model and the interrupted request does. With none open the figure
  // says `unknown-model` rather than guessing at the run's usual one.
  const { usage, usageBasis } = resolveUsage(
    payload.usage?.normalized,
    request,
    payload.deltaCount,
    'cancelled',
    options,
  )
  const model = request === undefined ? undefined : { ...request }

  return {
    ...runRow(event, spans, options.reader, 'cancelled'),
    ...(request === undefined ? {} : { providerId: request.providerId, model: request.model }),
    ...(usage === undefined ? {} : { usage }),
    usageBasis,
    cost: priceUsage(usage, options.prices, model),
  }
}

function step(
  event: DurableEvent,
  spans: StreamSpans,
  reader: string,
  outcome: 'completed' | 'failed',
  failureCode?: string,
): StepMetrics {
  // Both payloads carry `stepIndex`; the failed one's extra field arrives as an
  // argument, so this reads one shape rather than narrowing a union twice.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const payload = event.payload as StepStartedPayload
  const started = spans.openStep
  spans.openStep = undefined
  return {
    ...common(event, spans, reader),
    kind: 'step',
    outcome,
    stepIndex: payload.stepIndex,
    ...(started === undefined ? {} : { startedAt: started.at, durationMs: event.ts - started.at }),
    ...(failureCode === undefined ? {} : { failureCode }),
  }
}

function runRow(
  event: DurableEvent,
  spans: StreamSpans,
  reader: string,
  outcome: 'completed' | 'failed' | 'cancelled',
): RunMetrics {
  const startedAt = spans.runStartedAt
  return {
    ...common(event, spans, reader),
    kind: 'run',
    outcome,
    ...(startedAt === undefined ? {} : { startedAt, durationMs: event.ts - startedAt }),
  }
}

/** The envelope's correlation chain, which every row carries. */
function common(event: DurableEvent, spans: StreamSpans, reader: string): MetricsRecordCommon {
  return {
    id: event.id,
    reader,
    metricsVersion: METRICS_VERSION,
    seq: event.seq,
    ts: event.ts,
    tenantId: event.tenantId,
    conversationId: event.conversationId,
    traceId: event.traceId,
    ...(event.runId === undefined ? {} : { runId: event.runId }),
    ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    principal: event.principal,
    ...(spans.runKind === undefined ? {} : { runKind: spans.runKind }),
    ...(spans.eval === undefined ? {} : { eval: spans.eval }),
  }
}

interface ResolvedUsage {
  readonly usage: NormalizedUsage | undefined
  readonly usageBasis: UsageBasis
}

function resolveUsage(
  reported: NormalizedUsage | undefined,
  request:
    | { readonly model: string; readonly providerId: string; readonly renderedBytes?: number }
    | undefined,
  deltaCount: number | undefined,
  outcome: UsageEstimateInput['outcome'],
  options: MetricsFoldOptions,
): ResolvedUsage {
  if (reported !== undefined) return { usage: reported, usageBasis: 'reported' }
  if (options.estimateUsage === undefined || request === undefined) {
    return { usage: undefined, usageBasis: 'absent' }
  }
  const estimated = options.estimateUsage({
    providerId: request.providerId,
    model: request.model,
    ...(deltaCount === undefined ? {} : { deltaCount }),
    outcome,
    ...(request.renderedBytes === undefined ? {} : { renderedBytes: request.renderedBytes }),
  })
  if (estimated === undefined) return { usage: undefined, usageBasis: 'absent' }
  return { usage: estimated, usageBasis: 'estimated' }
}

/**
 * Output tokens per second across the streaming window. Absent rather than zero
 * when either end is missing or the two are the same millisecond — a division
 * that would report infinity is not a measurement.
 */
function tokensPerSecond(
  usage: NormalizedUsage | undefined,
  firstTokenAt: number | undefined,
  lastTokenAt: number | undefined,
): { outputTokensPerSecond?: number } {
  if (usage === undefined || firstTokenAt === undefined || lastTokenAt === undefined) return {}
  const seconds = (lastTokenAt - firstTokenAt) / 1000
  if (seconds <= 0) return {}
  return { outputTokensPerSecond: usage.outputTokens / seconds }
}

/**
 * A tool call's own metered spend and its price, read by name off the payload.
 * Nothing at all when the tool reported none, so a call that spent nothing has
 * no cost figure to be counted as unpriced.
 */
function spendOf(
  spend: readonly MeteredSpend[] | undefined,
  options: MetricsFoldOptions,
): Pick<ToolCallMetrics, 'spend' | 'cost'> {
  if (spend === undefined || spend.length === 0) return {}
  const copied = spend.map((entry) => ({ meter: entry.meter, quantity: entry.quantity }))
  return { spend: copied, cost: priceSpend(copied, options.prices) }
}

function requireToolCallId(event: DurableEvent): ToolCallMetrics['toolCallId'] {
  const id = event.toolCallId
  if (id === undefined) {
    throw new Error(`a ${event.type} arrived with no toolCallId on its envelope`)
  }
  return id
}
