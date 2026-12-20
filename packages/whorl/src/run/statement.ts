/**
 * Reading a restated field back, whether its value is in the event or in a
 * blob beside it.
 *
 * A record states a field in full, states it in full with the value in a blob,
 * or points back at the step that did. Following a pointer needs the run's own
 * stream and is the caller's job — it is one hop inside one stream, and the
 * caller is the one holding those events. Fetching a blob needs the driver and
 * the conversation, which is what this file is for.
 */

import type { ConversationScope, StorageDriver } from '../log/index.js'
import type { RestatedBlob, RestatedValue } from './events.js'

const UTF8 = new TextDecoder()

/**
 * The value of one full statement, fetching it when it went to a blob.
 *
 * `undefined` means the statement named a blob and the blob is not there. Every
 * way that happens is the same answer to a reader: a crash between the write of
 * the blob and the write of the event that named it, a conversation destroyed
 * since, or a record moved to storage that never held the blob. The value
 * cannot be rebuilt, and saying so is the honest end of it.
 *
 * No hash check here. `readBlob` found the content by its own address, so a
 * truthful driver returned the bytes that hash to it. The field's hash is over
 * different bytes — the prompt text itself, say, rather than its JSON — so
 * checking that one means knowing how this particular field hashes, which is
 * the caller's knowledge and not this file's.
 *
 * @stable
 */
export async function readStatement<T>(
  driver: StorageDriver,
  scope: ConversationScope,
  statement: RestatedValue<T> | RestatedBlob,
): Promise<T | undefined> {
  if ('value' in statement) return statement.value
  const bytes = await driver.readBlob(scope, statement.uri)
  if (bytes === undefined) return undefined
  // The blob holds `JSON.stringify(value)`, written by the loop. A driver that
  // returned something else is one that lost the bytes, which is the same
  // unreadable answer as a missing blob.
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return JSON.parse(UTF8.decode(bytes)) as T
  } catch {
    return undefined
  }
}
