/**
 * An audit store that keeps its records in the Postgres database the log lives
 * in.
 *
 * The trail survives a restart, so the store can honestly be registered with
 * the deletion gate. A gating reader is one that kept what it read, and a
 * memory store does not.
 *
 * It writes its records and its checkpoint in one transaction and says so
 * through `savesCheckpoint`. A record carries its source event's id and the
 * store keys on it, so a re-fold overwrites and doubles nothing. The one
 * transaction buys a shorter restart.
 *
 * After a conversation is destroyed, these rows are the only copy of anything
 * about it. `destroyConversation` takes the log's records and checkpoints and
 * knows nothing about this table. How long a trail is kept, and where it is
 * backed up, is the host's decision.
 */

import type { AuditBatch, AuditRecord, AuditStore } from '@rrharvey/whorl/audit'
import type { PostgresDriver } from '../index.js'
import {
  appendRecords,
  countRecords,
  getRecord,
  selectRecords,
  type RecordQuery,
} from './records.js'
import { prepareStoreSchema } from './schema.js'

/**
 * Filters for reading audit records back from a {@link PostgresAuditStore}.
 *
 * @stable
 */
export type AuditQuery = RecordQuery

/**
 * Keeps audit records in a Postgres database.
 *
 * @stable
 */
export class PostgresAuditStore implements AuditStore {
  /**
   * Set, because {@link PostgresAuditStore.append} writes the checkpoint row
   * itself. The projection above then writes none.
   */
  readonly savesCheckpoint = true

  readonly #driver: PostgresDriver

  /**
   * Creates the table if it is missing, and refuses one written by another
   * version.
   *
   * Takes the driver, so the store shares its pool and its schema. Nothing it
   * writes skips the epoch check, because the epoch guards a stream's records
   * and this writes only its own table and a reader's position.
   */
  static async open(driver: PostgresDriver): Promise<PostgresAuditStore> {
    await prepareStoreSchema(driver, 'audit_records')
    return new PostgresAuditStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
  }

  append(batch: AuditBatch): Promise<void> {
    return appendRecords(this.#driver, 'audit_records', batch, (record) => record.type)
  }

  get(reader: string, id: string): Promise<AuditRecord | undefined> {
    return getRecord(this.#driver, 'audit_records', reader, id)
  }

  /**
   * The trail, grouped by reader, then conversation, then run, and within a run
   * by position in its stream.
   *
   * Stated, never left as whatever order the rows went in. That order depends
   * on which streams were folded when, so two hosts with the same trail would
   * read it back differently, and a rebuild would reorder it.
   */
  async records(query: AuditQuery = {}): Promise<readonly AuditRecord[]> {
    return selectRecords(this.#driver, 'audit_records', query)
  }

  /**
   * How many records the query selects, without reading any of them.
   *
   * The trail is the table meant to outlive everything else, so it is the one
   * a caller should ask the size of before deciding how much of it to pull
   * back. `limit` is ignored.
   */
  count(query: AuditQuery = {}): Promise<number> {
    return countRecords(this.#driver, 'audit_records', query)
  }
}
