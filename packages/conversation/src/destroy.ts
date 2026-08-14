/**
 * Deletion's second phase: removing the bytes, once it is allowed.
 *
 * The first phase is `ConversationWriter.markDeleted`, which closes the
 * conversation immediately. This is what comes after, and it is deliberately
 * something a host calls about a conversation it names. Nothing here sweeps for
 * marks: finding them would mean walking every tenant and folding every
 * conversation, which needs paging and a cadence policy there is no usage to
 * size yet. A host already knows which conversation it deleted.
 *
 * The consequence of that is worth knowing. A conversation nobody comes back
 * for keeps its bytes: frozen, invisible, and still stored. Only the host can
 * tell that apart from one that is legitimately still waiting on a slow reader.
 *
 * Nothing here opens a stream. The fold and the gate both read, so a live
 * writer somewhere else is never fenced by asking whether destruction may
 * proceed — and if it may, the driver's own tombstones are what stop that
 * writer afterwards.
 */

import {
  checkDeletionGate,
  type ConversationScope,
  type ReaderBehind,
  type ReaderRegister,
  type StorageDriver,
  type StreamId,
} from '@rharvey/whorl-log'
import { DestroyRacedError } from '@rharvey/whorl-log'
import { foldStream } from './fold.js'

export type DestroyOutcome =
  | { readonly destroyed: true }
  /** No `conversation.deletion.marked` on the conversation's stream. */
  | { readonly destroyed: false; readonly reason: 'not-marked' }
  /** At least one registered reader has not folded to the end yet. */
  | {
      readonly destroyed: false
      readonly reason: 'readers-behind'
      readonly behind: readonly ReaderBehind[]
    }
  /**
   * Something was written between the gate's check and the removal, so the
   * driver refused and nothing was destroyed. Ask again: the ordinary cause is
   * a run that was still finishing when the conversation was deleted, and it
   * stops on its own within a step.
   */
  | { readonly destroyed: false; readonly reason: 'raced' }

export interface DestroyRequest {
  readonly driver: StorageDriver
  /**
   * Which readers destruction waits for. Required, and an empty list has to be
   * passed on purpose — a host running no projections and a host that forgot to
   * list the ones it runs look identical to anything that fills this in on its
   * own, and only one of them is safe.
   */
  readonly register: ReaderRegister
  readonly scope: ConversationScope
}

/**
 * Destroys a deleted conversation if every registered reader has caught up.
 *
 * Safe to call repeatedly. A conversation that is already gone reports
 * `not-marked`, because a destroyed stream reads as empty and an empty stream
 * carries no mark — there is nothing left to delete either way.
 */
export async function destroyMarkedConversation(request: DestroyRequest): Promise<DestroyOutcome> {
  const stream: StreamId = {
    scope: 'conversation',
    tenantId: request.scope.tenantId,
    conversationId: request.scope.conversationId,
  }
  const tree = await foldStream(request.driver, stream)
  if (!tree.deleted) return { destroyed: false, reason: 'not-marked' }

  const gate = await checkDeletionGate(request.driver, request.register, request.scope)
  if (!gate.open) return { destroyed: false, reason: 'readers-behind', behind: gate.behind }

  try {
    await request.driver.destroyConversation(request.scope, gate.verified)
  } catch (error) {
    // The one failure that is not a failure. The gate was computed against a
    // conversation that has since changed, so the answer is to compute it
    // again rather than to give up or to force it through.
    if (error instanceof DestroyRacedError) return { destroyed: false, reason: 'raced' }
    throw error
  }
  return { destroyed: true }
}
