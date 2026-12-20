/**
 * Archiving and unarchiving a conversation from the dev tools.
 *
 * Archive is a listing preference: an archived conversation leaves the list
 * until someone asks for archived ones, and nothing else about it changes. The
 * conversation's writer records it as a `conversation.archived` or
 * `conversation.unarchived` event, so the CLI and the web UI read the same
 * answer off the log.
 */

import type { CommandContext, ConversationWriter } from '@rrharvey/whorl/conversation'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl/log'

/**
 * What archiving or unarchiving answered.
 *
 * @advanced
 */
export type ArchiveOutcome =
  | {
      readonly ok: true
      /** Whether the conversation is archived now. */
      readonly archived: boolean
      /** False when the conversation was already where the caller asked, so nothing was written. */
      readonly changed: boolean
    }
  | { readonly ok: false; readonly reason: 'not-found' | 'deleted' }

/**
 * True when the conversation has any stream at all. Archiving one that was
 * never written to would create it just to hide it, so callers check first.
 *
 * @internal
 */
export async function conversationExists(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<boolean> {
  return (await driver.listStreams(scope)).length > 0
}

/**
 * Archives or unarchives through the conversation's writer. Asking for the
 * state the conversation is already in writes nothing and still answers
 * `ok`, because the caller got what it asked for.
 *
 * @internal
 */
export async function setArchived(
  conversation: ConversationWriter,
  context: CommandContext,
  archived: boolean,
): Promise<ArchiveOutcome> {
  const result = archived
    ? await conversation.archive(context)
    : await conversation.unarchive(context)
  if (result.ok) return { ok: true, archived, changed: true }
  if (result.reason === 'deleted') return { ok: false, reason: 'deleted' }
  return { ok: true, archived, changed: false }
}
