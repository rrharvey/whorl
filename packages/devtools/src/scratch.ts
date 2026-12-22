/**
 * A driver whose checkpoints live in memory and vanish with it.
 *
 * The cost and score views run a projection once, against one conversation or
 * one run, and throw it away. A projection saves its position through the
 * driver, so on the real driver every page load left a checkpoint row behind
 * in the host's database. Nothing deletes a checkpoint, so the rows piled up
 * for good. Handing the projection this wrapper keeps its positions out of
 * the database. Every other call goes to the real driver.
 *
 * The wrapper never writes a checkpoint to the real driver, and it never
 * reads one. A fresh wrapper starts every reader at 0, which is what an
 * ad hoc projection with an empty store needs.
 */

import { type Checkpoint, type StorageDriver, type StreamId } from '@rharvey/whorl/log'
import { streamKey } from '@rharvey/whorl/log/advanced'

export function withScratchCheckpoints(driver: StorageDriver): StorageDriver {
  const positions = new Map<string, Map<string, number>>()
  // Two stream ids that name the same stream are not the same object, so the
  // positions are filed under the stream's key.
  const readersOf = (stream: StreamId): Map<string, number> => {
    const key = streamKey(stream)
    const known = positions.get(key)
    if (known !== undefined) return known
    const made = new Map<string, number>()
    positions.set(key, made)
    return made
  }

  const watch = driver.watch?.bind(driver)
  const listRecentConversations = driver.listRecentConversations?.bind(driver)

  return {
    open: (stream, options) => driver.open(stream, options),
    read: (stream, fromSeq, limit) => driver.read(stream, fromSeq, limit),
    listStreams: (scope) => driver.listStreams(scope),
    listConversations: (query) => driver.listConversations(query),
    listTenants: () => driver.listTenants(),
    loadCheckpoint: (reader, stream) => Promise.resolve(readersOf(stream).get(reader) ?? 0),
    saveCheckpoint: (reader, stream, seq) => {
      readersOf(stream).set(reader, seq)
      return Promise.resolve()
    },
    listCheckpoints: (stream) =>
      Promise.resolve(
        [...readersOf(stream)].map(([reader, seq]): Checkpoint => ({ reader, stream, seq })),
      ),
    putBlob: (scope, blob) => driver.putBlob(scope, blob),
    readBlob: (scope, uri) => driver.readBlob(scope, uri),
    destroyConversation: (scope, verified) => driver.destroyConversation(scope, verified),
    close: () => driver.close(),
    ...(watch === undefined ? {} : { watch }),
    ...(listRecentConversations === undefined ? {} : { listRecentConversations }),
  }
}
