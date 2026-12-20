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
 * Recovery closes it. A host calls {@link recoverAbandonedRequests} for a
 * conversation when it starts, before it runs any turn there. Each open
 * request gets a `model.request.abandoned`, then the run gets `step.failed`
 * and `run.failed`. The projection then reads the request off the log like any
 * other: as spend it cannot measure, or as an estimate when the host supplies
 * one. The projection itself stays a plain reading of the log, with no clock
 * and no guess.
 *
 * **What says the process is gone is the host, never a timeout.** A request
 * that has been open for a minute may be a slow model or a dead process, and a
 * timeout would have to guess which. A host that has just started knows that
 * no turn of its own is running yet, and that is the fact recovery rests on.
 * The cost of being wrong is bounded: closing a run takes over its stream, so
 * a process that was only stalled has its next write rejected, and its answer
 * never lands on a run that recovery already closed. The second writer wins.
 *
 * Same split as `expire.ts`. {@link findAbandonedRequests} only reads, so it is
 * safe from anywhere. {@link abandonRequest} writes, through a conversation
 * writer the caller already holds.
 */

import type { CommandContext, ConversationWriter } from '../conversation/index.js'
import type { DurableEvent, EventId, RunId, StepId } from '../events/index.js'
import type { ConversationScope, LogNotifier, StorageDriver } from '../log/index.js'
import {
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  STEP_FAILED,
  STEP_STARTED,
} from './events.js'
import { readStream } from './read.js'
import { openRun } from './writer.js'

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

/**
 * Where `findAbandonedRequests` looks: one conversation in one storage driver.
 *
 * @internal
 */
export interface AbandonedRequestQuery {
  readonly driver: StorageDriver
  readonly scope: ConversationScope
}

/**
 * Every request under one conversation that went out and was never answered,
 * in a run that never ended.
 *
 * It only reads, so asking costs nothing but a read per run stream. Sub-runs
 * are included: a compaction's summary request and a tool's own model call are
 * spend like any other.
 *
 * @internal
 */
export async function findAbandonedRequests(
  query: AbandonedRequestQuery,
): Promise<readonly AbandonedRequest[]> {
  const streams = await query.driver.listStreams(query.scope)
  const found: AbandonedRequest[] = []
  for (const stream of streams) {
    if (stream.scope !== 'run') continue
    // One stream at a time, for the reason `findExpiredSuspensions` gives: a
    // start-up sweep should not turn into a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const open = openRequest(stream.runId, await readStream(query.driver, stream))
    if (open !== undefined) found.push(open)
  }
  return found
}

/**
 * Settings for `abandonRequest`.
 *
 * @internal
 */
export interface AbandonRequestOptions {
  readonly driver: StorageDriver
  /** A writer the caller already holds. Never opened here, so nobody else's is taken over. */
  readonly conversation: ConversationWriter
  readonly abandoned: AbandonedRequest
  /** Who is recovering. `causedBy` is replaced with the request being closed. */
  readonly context: CommandContext
  readonly notifier?: LogNotifier
}

/**
 * Closes one abandoned request and ends the run it was in.
 *
 * Three events on the run's own stream, flushed together:
 * `model.request.abandoned`, `step.failed`, and `run.failed`, all with the code
 * {@link REQUEST_ABANDONED}. The run ends because nothing can carry it on. The
 * answer it was waiting for is gone, and sending the request again would be
 * new spend for a turn nobody is watching.
 *
 * Opening the run stream takes over its writer slot, the same as an expiry
 * does. A process that was only stalled then has its next write rejected,
 * which is what should happen to a run that has been declared over.
 *
 * @internal
 */
export async function abandonRequest(options: AbandonRequestOptions): Promise<void> {
  const { abandoned } = options
  const run = await openRun(
    options.driver,
    options.conversation,
    { ...options.context, causedBy: abandoned.requestEventId },
    {
      runId: abandoned.runId,
      ...(abandoned.parentRunId === undefined ? {} : { parentRunId: abandoned.parentRunId }),
      ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
    },
  )
  try {
    const failure = {
      code: REQUEST_ABANDONED,
      message:
        `the process that sent the ${abandoned.model} request ended before any response was` +
        ` recorded, so whether the provider answered or billed it is not known`,
    }
    const refs = abandoned.stepId === undefined ? {} : { stepId: abandoned.stepId }
    run.stage(MODEL_REQUEST_ABANDONED, failure, refs)
    run.stage(STEP_FAILED, { ...failure, stepIndex: abandoned.stepIndex }, refs)
    const ended = run.stage(RUN_FAILED, failure)
    await run.flushThrough(ended.seq)
    await run.recordStatus('finished')
  } finally {
    await run.close()
  }
}

/**
 * Settings for `recoverAbandonedRequests`.
 *
 * @stable
 */
export interface RecoverRequest {
  readonly driver: StorageDriver
  /** The conversation's writer, which the starting host has just opened. */
  readonly conversation: ConversationWriter
  readonly context: CommandContext
  readonly notifier?: LogNotifier
}

/**
 * Finds every abandoned request under the conversation and closes each one.
 * Returns what it closed.
 *
 * Call it when a host starts, after opening the conversation's writer and
 * before running a turn there. Calling it again closes nothing twice, because
 * a closed request's run has ended and is not found again. Calling it while
 * another process is still running a turn in the same conversation ends that
 * turn, so a host that shares a conversation across processes must not.
 *
 * @stable
 */
export async function recoverAbandonedRequests(
  request: RecoverRequest,
): Promise<readonly AbandonedRequest[]> {
  const found = await findAbandonedRequests({
    driver: request.driver,
    scope: request.conversation.scope,
  })
  for (const abandoned of found) {
    // In turn, each through the one conversation writer the caller holds.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await abandonRequest({
      driver: request.driver,
      conversation: request.conversation,
      abandoned,
      context: request.context,
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
    })
  }
  return found
}
