/**
 * Closing a model request whose process died before the answer came back.
 *
 * The loop writes `model.request.started` to disk before the request goes
 * out, because a request is spend: the provider may bill it whether or not
 * anyone is left to read the answer. A process killed mid-request therefore
 * leaves a run stream ending on that event, with no response and no run
 * ending after it. Nothing will ever close that span by itself, so the
 * metrics projection would never count the request, and a spend cap reading
 * its totals would never see it.
 *
 * Recovery closes it. A host calls `recoverRuns` for a conversation when it
 * starts, before it runs any turn there. Each open request gets a
 * `model.request.abandoned`, and the run is ended or carried on. The
 * projection then reads the request off the log like any other: as spend it
 * cannot measure, or as an estimate when the host supplies one. The projection
 * itself stays a plain reading of the log, with no clock and no guess.
 *
 * **What says the process is gone is the host, never a timeout.** A request
 * that has been open for a minute may be a slow model or a dead process, and a
 * timeout would have to guess which. A host that has just started knows that
 * no turn of its own is running yet, and that is the fact recovery rests on.
 * The cost of being wrong is bounded: closing a run takes over its stream, so
 * a process that was only stalled has its next write rejected, and its answer
 * never lands on a run that recovery already closed. The second writer wins.
 *
 * This file only reads. `recover.ts` writes, through a conversation writer
 * the caller already holds.
 */

import type { DurableEvent, EventId, RunId, StepId } from '../events/index.js'
import {
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  STEP_STARTED,
} from './events.js'

/**
 * The code an abandoned request, and the step and run it ends, carry.
 *
 * @internal
 */
export const REQUEST_ABANDONED = 'request-abandoned'

/**
 * One request a run stream started and nothing ever answered.
 *
 * @stable
 */
export interface AbandonedRequest {
  readonly runId: RunId
  /** Set when the run is a sub-run, such as a compaction or a tool's own model call. */
  readonly parentRunId?: RunId
  /** The `model.request.started` event, which the closing event names as its cause. */
  readonly requestEventId: EventId
  readonly requestSeq: number
  /** When the request went out, by the clock of the process that sent it. */
  readonly requestedAt: number
  readonly providerId: string
  readonly model: string
  /** The step the request belongs to, for the `step.failed` that ends it. */
  readonly stepIndex: number
  readonly stepId?: StepId
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  return typeof value === 'string' ? value : ''
}

/**
 * The open request on one run's events, if the run never ended.
 *
 * A run that ended is left alone, even with a request still open in it. Its
 * ending was written by a live process, so nothing died there to recover.
 * Pure and total over log data, like `reconcile`: a record this build cannot
 * read is skipped, never thrown on.
 *
 * @internal
 */
export function openRequest(
  runId: RunId,
  events: readonly DurableEvent[],
): AbandonedRequest | undefined {
  let open: AbandonedRequest | undefined
  let stepIndex = -1
  let parentRunId: RunId | undefined

  for (const event of events) {
    parentRunId ??= event.parentRunId
    switch (event.type) {
      case RUN_COMPLETED:
      case RUN_FAILED:
      case RUN_CANCELLED:
        return undefined
      case STEP_STARTED: {
        const index = isRecord(event.payload) ? event.payload['stepIndex'] : undefined
        if (typeof index === 'number') stepIndex = index
        break
      }
      case MODEL_REQUEST_STARTED: {
        if (event.durability !== 'durable') break
        const payload = isRecord(event.payload) ? event.payload : {}
        open = {
          runId,
          ...(parentRunId === undefined ? {} : { parentRunId }),
          requestEventId: event.id,
          requestSeq: event.seq,
          requestedAt: event.ts,
          providerId: text(payload, 'providerId'),
          model: text(payload, 'model'),
          stepIndex: Math.max(stepIndex, 0),
          ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
        }
        break
      }
      case MODEL_RESPONSE_COMPLETED:
      case MODEL_RESPONSE_FAILED:
      case MODEL_REQUEST_ABANDONED:
        open = undefined
        break
      default:
        break
    }
  }
  return open
}
