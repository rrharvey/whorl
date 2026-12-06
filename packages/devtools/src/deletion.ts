/**
 * Deleting a conversation from the dev tools, for good.
 *
 * It runs Whorl's two steps back to back. The mark freezes the conversation
 * and keeps it out of every prompt and listing from then on. The destroy step
 * then erases the streams and blobs, and the rows the host's erasers name,
 * once every reader in the register has read past the mark. A reader that is
 * behind leaves the conversation marked, and asking again finishes it.
 *
 * Delete is on only when the host names the readers it waits for, even as an
 * empty list. Whorl will not guess that list, because a host running no
 * readers and a host that forgot to name them look the same.
 */

import {
  destroyMarkedConversation,
  findMarkedConversations,
  type CommandContext,
  type ConversationEraser,
  type ConversationWriter,
  type ErasedRows,
} from '@rrharvey/whorl-conversation'
import type { ConversationId, TenantId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'

/** What deleting needs from the host: the readers to wait for, and the stores to erase. */
export interface DeletionSettings {
  /**
   * The readers destruction waits for, by the name each saves its checkpoints
   * under. An empty list waits for none, and has to be given on purpose.
   */
  readonly readers: readonly string[]
  /** Stores that copied the conversation's content out of the log, such as a host recorder. */
  readonly erasers?: readonly ConversationEraser[]
}

/** How a delete ended. */
export type DeleteOutcome =
  | {
      readonly destroyed: true
      /** What each eraser removed. Absent when the host named none. */
      readonly erased?: readonly ErasedRows[]
    }
  | {
      /** Marked, so it is frozen and hidden, and erased once these readers catch up. */
      readonly destroyed: false
      readonly waitingOn: readonly string[]
    }

/** How many times to look again, and how long to wait between, while readers catch up. */
export interface DestroyPatience {
  readonly attempts: number
  readonly delayMs: number
}

/** Looks once and answers. The CLI's default, since a reader in another process may take a while. */
export const NO_PATIENCE: DestroyPatience = { attempts: 1, delayMs: 0 }

/**
 * Marks the conversation deleted, with reason `user-request`. A conversation
 * that is already marked stays as it is, so a second delete goes straight on
 * to the destroy step.
 */
export async function markForDeletion(
  conversation: ConversationWriter,
  context: CommandContext,
): Promise<void> {
  await conversation.markDeleted({ ...context, reason: 'user-request' })
}

/**
 * Runs the destroy step on a marked conversation, looking again up to
 * `patience.attempts` times while a reader catches up or a late write races
 * the removal.
 */
export async function destroyWhenReady(
  driver: StorageDriver,
  scope: ConversationScope,
  settings: DeletionSettings,
  patience: DestroyPatience = NO_PATIENCE,
): Promise<DeleteOutcome> {
  let waitingOn: readonly string[] = []
  for (let attempt = 0; attempt < patience.attempts; attempt += 1) {
    if (attempt > 0) {
      // Waiting is the point: each look has to give the readers time to move.
      // oxlint-disable-next-line eslint/no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, patience.delayMs))
    }
    // oxlint-disable-next-line eslint/no-await-in-loop
    const outcome = await destroyMarkedConversation({
      driver,
      register: settings.readers.map((reader) => ({ reader })),
      scope,
      ...(settings.erasers === undefined ? {} : { erasers: settings.erasers }),
    })
    if (outcome.destroyed) {
      return outcome.erased === undefined
        ? { destroyed: true }
        : { destroyed: true, erased: outcome.erased }
    }
    // No mark and no streams means another caller finished it first. No mark
    // and streams still there is a live conversation, which this must not touch.
    if (outcome.reason === 'not-marked') {
      // oxlint-disable-next-line eslint/no-await-in-loop
      if ((await driver.listStreams(scope)).length > 0) {
        throw new Error(`conversation ${scope.conversationId} is not marked deleted`)
      }
      return outcome.erased === undefined
        ? { destroyed: true }
        : { destroyed: true, erased: outcome.erased }
    }
    if (outcome.reason !== 'raced') {
      waitingOn = [...new Set(outcome.behind.map((behind) => behind.reader))]
    }
  }
  return { destroyed: false, waitingOn }
}

/** One conversation `retryDeletions` looked at, and how it ended. */
export interface DeletionRetry {
  readonly conversationId: ConversationId
  /** When it was marked, in epoch milliseconds. */
  readonly markedAt: number
  readonly outcome: DeleteOutcome
}

/**
 * Runs the destroy step on every conversation in the tenant that is marked
 * deleted and still stored, longest wait first. Reads every conversation's own
 * stream to find them, so it suits a command, not a request path.
 */
export async function retryDeletions(
  driver: StorageDriver,
  tenantId: TenantId,
  settings: DeletionSettings,
): Promise<readonly DeletionRetry[]> {
  const marked = await findMarkedConversations({ driver, tenantId })
  const retried: DeletionRetry[] = []
  for (const waiting of marked) {
    // One at a time, so a sweep is not a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const outcome = await destroyWhenReady(driver, waiting.scope, settings)
    retried.push({
      conversationId: waiting.scope.conversationId,
      markedAt: waiting.markedAt,
      outcome,
    })
  }
  return retried
}
