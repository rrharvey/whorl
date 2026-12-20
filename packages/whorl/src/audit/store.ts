/**
 * Where audit records go, and the one ordering rule that matters.
 *
 * A checkpoint holds a position and nothing else, so each reader owns its own
 * output. That gives the rule: **make the records durable, then move the
 * checkpoint. Never the other way round.** Deletion destroys a record once
 * every reader has passed it, so a checkpoint that runs ahead of the work it
 * claims destroys data nobody ever read.
 *
 * The two writes are not atomic, so a crash can land between them and the
 * restart folds those events again. That is the safe direction, and it is why
 * {@link AuditRecord.id} is the source event's id: a store keys on it and
 * overwrites, so a re-fold produces the same trail rather than a doubled one.
 *
 * A store that lives in the same database as the log can do better and write
 * both in one transaction, which leaves no gap to survive. It cannot call the
 * driver's `saveCheckpoint` to do that — that method opens its own transaction
 * — so it writes the checkpoint row itself and sets {@link
 * AuditStore.savesCheckpoint}. Leaving the flag off is the safe default: the
 * projection then saves the checkpoint separately, which costs a second write
 * and never costs a record.
 *
 * `@rrharvey/whorl/sqlite-stores` has that store, on the reference driver's file.
 * {@link MemoryAuditStore} below is for tests and for a process whose trail does
 * not need to outlive it.
 */

import type { ProjectionBatch, ProjectionStore } from '../log/index.js'
import type { AuditRecord } from './record.js'

/**
 * The audit records one batch of events produced, written to the store together
 * with the reader's new position.
 *
 * @stable
 */
export type AuditBatch = ProjectionBatch<AuditRecord>

/**
 * Where audit records go. Keyed by record id and reader name, so folding the
 * same event twice leaves one record.
 *
 * @stable
 */
export type AuditStore = ProjectionStore<AuditRecord>

/**
 * An audit store that keeps everything in a Map. For tests and for reading a
 * short-lived process's trail — it is durable for exactly as long as the
 * process is.
 *
 * @stable
 */
export class MemoryAuditStore implements AuditStore {
  readonly #records = new Map<string, AuditRecord>()

  append(batch: AuditBatch): Promise<void> {
    for (const record of batch.records) this.#records.set(key(record.reader, record.id), record)
    return Promise.resolve()
  }

  /** Every record held, oldest first within a stream. Insertion order otherwise. */
  records(): readonly AuditRecord[] {
    return [...this.#records.values()]
  }

  get(reader: string, id: string): AuditRecord | undefined {
    return this.#records.get(key(reader, id))
  }

  get size(): number {
    return this.#records.size
  }
}

/** Length-prefixed, like `streamKey`, so no reader name can be built to collide with another. */
function key(reader: string, id: string): string {
  return `${reader.length}:${reader}/${id}`
}
