/**
 * Deletion's second phase: removing the bytes, once it is allowed.
 *
 * The first phase is `ConversationWriter.markDeleted`, which closes the
 * conversation immediately. This is what comes after: `destroyMarkedConversation`
 * removes the bytes of a conversation a caller names, and `findMarkedConversations`
 * is how a caller finds the ones it has forgotten.
 *
 * The finder came second, and the reason is worth keeping. Destroying is
 * something a host asks for about a conversation it names, so for a while a
 * deletion that was never followed up on was invisible: frozen, unreadable, and
 * still stored, with only the host able to tell it apart from one legitimately
 * waiting on a slow reader. Sweeping for marks looked like it needed a paging
 * and cadence policy nothing had sized. It needed one of those. The cadence is
 * still the host's — this is a query, not a schedule — but paging turned out to
 * be a real gap in the driver rather than an unanswered question, and it is
 * `ConversationQuery.order` now.
 *
 * Nothing here opens a stream. The fold and the gate both read, so a live
 * writer somewhere else never has its next write rejected by asking whether destruction may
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
 * too. So raising the alarm is the caller's. What changed with the finder is
 * who can hear it: any host willing to walk a tenant now reaches every waiting
 * deletion, not only the ones it kept its own note of.
 *
 * Worth knowing beside it: the one thing here that does run on a schedule,
 * `watchReaderLag`, has no idea any conversation is marked. A reader that is
 * behind reports the same either way, whether or not a deletion is waiting on
 * it. Lag says a reader has stopped; only this says an erasure is late.
 */

import type { ConversationId, TenantId } from '../events/index.js'
import {
  type ConversationScope,
  type ReaderBehind,
  type ReaderRegister,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { checkDeletionGate } from '../log/gate.js'
import { DestroyRacedError } from '../log/index.js'
import { foldStream } from './fold.js'

/** The conversation stream for a scope — the one the mark is written on. */
function conversationStream(scope: ConversationScope): StreamId {
  return {
    scope: 'conversation',
    tenantId: scope.tenantId,
    conversationId: scope.conversationId,
  }
}

/**
 * Removes one store's rows for a conversation, such as a host recorder's. The
 * destroy step calls it after the conversation's streams are gone, so content
 * the store copied out of the log goes with the conversation.
 *
 * @stable
 */
export interface ConversationEraser {
  /** Names the store in the outcome, such as `host-records`. */
  readonly name: string
  /**
   * Removes every row the store holds for the conversation and answers with
   * how many there were. It must be safe to call again, because a retry calls
   * it a second time.
   */
  erase(scope: ConversationScope): Promise<number>
}

/**
 * What one eraser did: how many rows it removed, or why it failed.
 *
 * @stable
 */
export type ErasedRows =
  | { readonly name: string; readonly removed: number }
  | { readonly name: string; readonly error: string }

/**
 * Whether a destroy removed the conversation, and the reason when it did not.
 *
 * @stable
 */
export type DestroyOutcome =
  | {
      readonly destroyed: true
      /** One entry per eraser, in the order given. Absent when the request named no erasers. */
      readonly erased?: readonly ErasedRows[]
    }
  /**
   * No `conversation.deletion.marked` on the conversation's stream. When the
   * conversation has no streams at all, because it was destroyed before or never
   * existed, the erasers still run and `erased` says what they did. That is how a
   * call after a failed eraser finishes the job.
   */
  | {
      readonly destroyed: false
      readonly reason: 'not-marked'
      readonly erased?: readonly ErasedRows[]
    }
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

/**
 * What destroying one marked conversation needs: the driver, the readers to
 * wait for, and the conversation.
 *
 * @stable
 */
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
  /**
   * Stores that copied the conversation's content out of the log, such as a
   * host recorder. Each one is called after the streams are removed. One that
   * throws does not stop the others, and the outcome reports its error.
   */
  readonly erasers?: readonly ConversationEraser[]
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * Destroys a deleted conversation if every registered reader has caught up,
 * then calls each eraser.
 *
 * Safe to call repeatedly. A conversation that is already gone reports
 * `not-marked`, because a destroyed stream reads as empty and an empty stream
 * carries no mark — there is nothing left to delete either way. Its erasers
 * still run, so a retry after an eraser failed removes what that one left.
 *
 * @stable
 */
export async function destroyMarkedConversation(request: DestroyRequest): Promise<DestroyOutcome> {
  const tree = await foldStream(request.driver, conversationStream(request.scope))
  if (!tree.deleted) {
    // Only a conversation with no streams left. One that still has streams and
    // no mark is live, and its stores' rows are not this call's to remove.
    const gone =
      request.erasers !== undefined &&
      (await request.driver.listStreams(request.scope)).length === 0
    return gone
      ? { destroyed: false, reason: 'not-marked', erased: await runErasers(request) }
      : { destroyed: false, reason: 'not-marked' }
  }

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
  return request.erasers === undefined
    ? { destroyed: true }
    : { destroyed: true, erased: await runErasers(request) }
}

/**
 * Calls each eraser in turn. One that throws is reported and the rest still
 * run, because a store that failed is no reason to keep another store's rows.
 */
async function runErasers(request: DestroyRequest): Promise<readonly ErasedRows[]> {
  const erased: ErasedRows[] = []
  for (const eraser of request.erasers ?? []) {
    try {
      // One store at a time, in the order the host named them.
      // oxlint-disable-next-line eslint/no-await-in-loop
      erased.push({ name: eraser.name, removed: await eraser.erase(request.scope) })
    } catch (error) {
      erased.push({
        name: eraser.name,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return erased
}

/**
 * A conversation that was marked deleted and whose bytes are still here.
 *
 * @stable
 */
export interface MarkedConversation {
  readonly scope: ConversationScope
  /** When the mark was written, off its envelope. */
  readonly markedAt: number
  /** How long it has been waiting since, as of the call. */
  readonly waitedMs: number
}

/**
 * Which tenant to list marked conversations for, and how many to ask the driver for at a time.
 *
 * @stable
 */
export interface MarkedConversationQuery {
  readonly driver: StorageDriver
  readonly tenantId: TenantId
  /**
   * How many conversations to ask the driver for at a time. Defaults to 100.
   *
   * This bounds one driver call, not the answer. The walk pages to the end of
   * the tenant either way — a deletion that fell off a page is a deletion
   * nobody would ever come back to, which is the whole thing this looks for.
   */
  readonly pageSize?: number
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

const DEFAULT_PAGE_SIZE = 100

/**
 * Every conversation in a tenant that is marked deleted and still stored,
 * longest wait first.
 *
 * This is the question a host cannot answer for itself. `destroyMarkedConversation`
 * is something a host calls about a conversation it names, so a deletion only
 * ever gets retried by a host that wrote down which ones it had started — and a
 * host that crashed between the mark and its own note has nothing left to look
 * up. The mark is on the log, so this finds it there instead.
 *
 * Nothing here destroys anything, and nothing here decides when to look. It
 * returns what is waiting and how long it has been waiting, and the host hands
 * whichever it likes to `destroyMarkedConversation`. That split is the same one
 * `findExpiredSuspensions` and `checkDeletionGate` take: the framework works out
 * the facts, the host owns the schedule and the policy.
 *
 * **What it costs.** A fold of each conversation's own stream, end to end — its
 * runs are not touched, since the mark is never written to one, but a
 * conversation's own stream is the long one. That is the price of asking the
 * log rather than an index, and it puts this on an operator's command or a slow
 * timer, not in a request path.
 *
 * @stable
 */
export async function findMarkedConversations(
  query: MarkedConversationQuery,
): Promise<readonly MarkedConversation[]> {
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE
  const now = (query.now ?? Date.now)()
  const found: MarkedConversation[] = []
  let after: ConversationId | undefined

  for (;;) {
    // Paging: each call starts where the last one stopped. `id` order is what
    // makes the walk finishable — see `ConversationQuery.order`.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const page = await query.driver.listConversations({
      tenantId: query.tenantId,
      order: 'id',
      limit: pageSize,
      ...(after === undefined ? {} : { after }),
    })

    for (const conversationId of page) {
      const scope: ConversationScope = { tenantId: query.tenantId, conversationId }
      // One conversation at a time. Reading a whole tenant's streams at once
      // would turn a background sweep into a load spike.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const tree = await foldStream(query.driver, conversationStream(scope))
      // The mark time, not the deleted flag. The fold sets the two together
      // from the same event, so this is the same test — and it is the one that
      // cannot hand back a wait computed from a timestamp that is not there.
      const markedAt = tree.deletedAt
      if (markedAt === undefined) continue
      found.push({ scope, markedAt, waitedMs: now - markedAt })
    }

    if (page.length < pageSize) break
    after = page.at(-1)
  }

  // Longest wait first, so the one most likely to be stuck is the one read
  // first. Ties keep the id order the walk found them in.
  return found.toSorted((a, b) => a.markedAt - b.markedAt)
}
