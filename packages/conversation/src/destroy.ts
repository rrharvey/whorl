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
 *
 * ## Waiting too long
 *
 * A gate is no livelier than its slowest reader, and one that has stopped for
 * good holds every deletion behind it forever. `overdueAfterMs` is how a caller
 * says when that stops being an acceptable wait, and the answer is a name for
 * the state — `readers-overdue` instead of `readers-behind` — and nothing else.
 * Nothing is destroyed differently and no reader is skipped.
 *
 * That is deliberate, and it is the whole design. Destroying a conversation a
 * gating reader never folded leaves a hole in that reader that the log can no
 * longer fill, because the records it would have been rebuilt from are the ones
 * being destroyed. Whether that trade is acceptable depends on what the reader
 * is for and what the host is obliged to do, neither of which the framework
 * knows. So it reports, and a person decides. When they decide to let the
 * deletion through, the way is the one that already existed: take the dead
 * reader out of the register, which is what `behind` names.
 *
 * The wait is measured from the mark, not from the reader. How far behind a
 * reader is says nothing about how long it has been that way — a conversation
 * with three events and a reader stuck at zero is three records behind and
 * stuck forever, and a busy stream can be thousands behind and perfectly
 * healthy. The mark carries the moment the obligation started, on its envelope,
 * which is also why this needed no new permanent field.
 *
 * Overdue is returned and never reported anywhere. This function is something a
 * host calls, with no schedule and no lifetime of its own to hang a sink on,
 * and every other write path in this package answers by returning an outcome
 * too. So raising the alarm is the caller's, and it only ever reaches a host
 * that comes back to retry its deletions — which, with nothing sweeping for
 * marks, is the only kind of host that would find out anyway.
 *
 * Worth knowing beside it: the one thing here that does run on a schedule,
 * `watchReaderLag`, has no idea any conversation is marked. A reader that is
 * behind reports the same either way, whether or not a deletion is waiting on
 * it. Lag says a reader has stopped; only this says an erasure is late.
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
   * The same situation as `readers-behind`, except this deletion has now waited
   * longer than the caller said it should. Nothing was destroyed and nothing
   * changed — the difference is that a human should look, because waiting is no
   * longer the expected state.
   *
   * `behind` is here and means the same thing, so a caller that does not care
   * about the distinction can read both outcomes the same way. It names the
   * readers to take out of the register, which is how a deletion past a dead
   * reader is actually let through.
   */
  | {
      readonly destroyed: false
      readonly reason: 'readers-overdue'
      readonly behind: readonly ReaderBehind[]
      /** When the conversation was marked deleted. */
      readonly markedAt: number
      /** How long it has been waiting since. */
      readonly waitedMs: number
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
  /**
   * How long this deletion may wait on its readers before the outcome says so.
   * Unset means never, which is what every caller got before this existed.
   *
   * The opposite of `register`, which has to be passed on purpose. The two
   * differ because of what happens when a caller says nothing: an unset
   * deadline reports what it always did, while an unset register would destroy
   * a conversation nothing had read.
   *
   * It belongs to the deletion rather than to a reader. The question is how
   * long *this erasure* may take, which is a policy the host is held to, not a
   * judgement about whether some projection is healthy — `readerLag` already
   * answers that one, and answers it per reader.
   *
   * It is the wait that is allowed, so exactly this long is not yet overdue.
   */
  readonly overdueAfterMs?: number
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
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
  if (!gate.open) {
    // A deleted conversation always has a mark time — the fold sets the two
    // together — so the missing case below cannot happen today. It is written
    // to keep waiting rather than to report overdue, because overdue exists to
    // tell somebody it is time to destroy data a reader never folded, and that
    // is not a thing to say on the strength of a fact that is not there. It is
    // the same safe direction the gate already takes for a reader with no saved
    // position.
    const markedAt = tree.deletedAt
    const overdueAfterMs = request.overdueAfterMs
    if (markedAt !== undefined && overdueAfterMs !== undefined) {
      const waitedMs = (request.now ?? Date.now)() - markedAt
      if (waitedMs > overdueAfterMs) {
        return {
          destroyed: false,
          reason: 'readers-overdue',
          behind: gate.behind,
          markedAt,
          waitedMs,
        }
      }
    }
    return { destroyed: false, reason: 'readers-behind', behind: gate.behind }
  }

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
