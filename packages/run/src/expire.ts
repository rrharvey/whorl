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

/**
 * Records that a suspended call gave up.
 *
 * Writes `tool.call.expired` on the conversation stream, which is where a
 * conversation-scoped fact about a run belongs and where every reader of the
 * tree will meet it.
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
}
