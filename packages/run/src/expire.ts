/**
 * Giving up on a suspended call that waited too long.
 *
 * A run that suspends on a client-side tool waits for a client that may never
 * come back. Without a way to give up, those runs accumulate forever — which is
 * what `tool.call.expired` exists to stop.
 *
 * There are two ways to reach it, and they must leave the same state behind.
 * One is a resume that arrives after the deadline and is refused. The other is
 * a host going looking for calls nobody ever answered. Both end here, so
 * neither can drift from the other.
 */

import type { CommandContext, ConversationWriter } from '@rharvey/whorl-conversation'
import type { RunId, ToolCallId } from '@rharvey/whorl-events'
import type { StorageDriver } from '@rharvey/whorl-log'
import type { LogNotifier } from '@rharvey/whorl-log'
import {
  TOOL_CALL_EXPIRED,
  TOOL_CALL_EXPIRED_VERSION,
  type ToolCallExpiredPayload,
} from './events.js'
import { failRun } from './loop.js'
import { openRun } from './writer.js'

/** One suspended call that has waited past its deadline. */
export interface ExpiredSuspension {
  readonly runId: RunId
  readonly toolCallId: ToolCallId
  /** The tool the model asked for. */
  readonly name: string
  /** How long the call actually waited, measured from when it started. */
  readonly waitedMs: number
  /** The deadline it was measured against, after the three layers were resolved. */
  readonly timeoutMs: number
  /** The step the run suspended on, for the failure it records. */
  readonly stepIndex: number
}

export interface ExpireRequest {
  readonly driver: StorageDriver
  /**
   * A writer the caller already holds. Never opened here: opening one fences
   * whoever has it, and a host sweeping its own conversations is the most
   * likely holder.
   */
  readonly conversation: ConversationWriter
  readonly expired: ExpiredSuspension
  readonly context: CommandContext
  readonly notifier?: LogNotifier
}

/** The message both paths report, so one wording describes one situation. */
export function expiryMessage(expired: ExpiredSuspension): string {
  return `${expired.name} waited ${expired.waitedMs}ms against a ${expired.timeoutMs}ms suspension timeout`
}

/** The code a run's failure carries when its suspension ran out. */
export const SUSPENSION_EXPIRED = 'suspension-expired'

/**
 * Records that a suspended call gave up, and ends the run it was holding.
 *
 * Two writes, in this order. `tool.call.expired` goes on the conversation
 * stream, which is where a conversation-scoped fact about a run belongs and
 * where every reader of the tree meets it. Then the run's own stream gets a
 * `run.failed`, because a run whose suspension ran out is over and its stream
 * is the only place that says so.
 *
 * The second write is what makes expiry visible. Without it a run stream ends
 * on `run.paused` forever: `reconcile` still reports the call as suspended,
 * anything asking for a run's state still answers "paused", and a search for
 * runs with an open span keeps returning it. All three read the run stream, and
 * none of them would ever see a conversation-scoped event.
 *
 * It also makes expiry idempotent without anything having to check. Once the
 * run reads as finished there is no suspension left to expire, so a second
 * resume is turned away as `not-paused` and a second sweep does not see it at
 * all.
 *
 * The order is the safe one. If the process dies between the two writes, the
 * call is expired and the run stream still ends on `run.paused` — which is
 * exactly the state this build had before the second write existed, so a crash
 * costs visibility and never correctness.
 *
 * Opening the run stream here is deliberate, and it is the one place this
 * differs from `resumeTurn`'s rule that validation opens nothing. That rule
 * protects a resume that turns out to be *wrong* from fencing a process that
 * was in the right. An expiry is not that: it is a decision that the run is
 * over, and a stalled process waking up to continue an expired call is exactly
 * what should be fenced.
 */
export async function expireSuspension(request: ExpireRequest): Promise<void> {
  const payload: ToolCallExpiredPayload = {
    name: request.expired.name,
    runId: request.expired.runId,
    waitedMs: request.expired.waitedMs,
    timeoutMs: request.expired.timeoutMs,
  }
  await request.conversation.recordEvent(
    TOOL_CALL_EXPIRED,
    TOOL_CALL_EXPIRED_VERSION,
    payload,
    request.context,
  )

  const run = await openRun(request.driver, request.conversation, request.context, {
    runId: request.expired.runId,
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })
  try {
    await failRun(
      run,
      request.expired.stepIndex,
      SUSPENSION_EXPIRED,
      expiryMessage(request.expired),
    )
  } finally {
    await run.close()
  }
}
