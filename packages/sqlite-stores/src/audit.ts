/**
 * An audit store that keeps its records in the driver's own database.
 *
 * The trail survives a restart, which is the point, and it is the first store
 * that can honestly be registered with the deletion gate — a gating reader is
 * one that genuinely kept what it read, and a memory store does not.
 *
 * It writes its records and its checkpoint in one transaction and says so
 * through `savesCheckpoint`. That closes the window a crash could land in, but
 * it is worth being clear about what the window costs without it: a record
 * carries its source event's id and this store keys on it, so a re-fold
 * overwrites rather than doubling. So the one transaction buys a shorter restart
 * rather than a trail that would otherwise be wrong.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 * One file holds the log and the trail together, so deleting that file to reset
 * a development database takes the audit trail with it — and after a conversation
 * is destroyed, these rows are the only copy of anything about it. A deployment
 * that has to keep a trail keeps it somewhere with its own retention and its own
 * backups.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { AuditBatch, AuditRecord, AuditStore } from '@rrharvey/whorl-audit'
import type { ConversationId, RunId, TenantId } from '@rrharvey/whorl-events'
import type { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { asInteger, asText, prepareStoreSchema, transaction, writeCheckpointRow } from './schema.js'

/**
 * Filters for reading audit records back from a {@link SqliteAuditStore}. Every
 * field is optional, and each one narrows the result.
 */
export interface AuditQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly tenantId?: TenantId
  readonly conversationId?: ConversationId
  /** Records this run wrote, and no others. Sub-runs are not followed. */
  readonly runId?: RunId
  /** No default. Left off, this reads the whole trail. */
  readonly limit?: number
}

/** Keeps audit records in a SQLite database. */
export class SqliteAuditStore implements AuditStore {
  /**
   * Set, because {@link SqliteAuditStore.append} writes the checkpoint row
   * itself. The projection above then writes none.
   */
  readonly savesCheckpoint = true

  readonly #database: DatabaseSync

  /**
   * Takes the driver rather than a connection, so this shares the one the driver
   * already holds. SQLite allows a single writer per file, and a second
   * connection opened on the same path would sit behind the driver's write lock
   * with no busy timeout to wait it out.
   *
   * Writing through the driver's connection skips epoch fencing, which is why
   * the driver warns against it. Nothing written here is fenced: these are this
   * package's own tables, plus the `checkpoints` row, and a reader's position
   * never was fenced — it does not own the stream.
   */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'audit_records')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  async append(batch: AuditBatch): Promise<void> {
    const insert = this.#database.prepare(
      `INSERT INTO audit_records
         (reader, id, tenant, conversation, run, seq, ts, label, principal, record)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (reader, id) DO UPDATE SET
         tenant = excluded.tenant,
         conversation = excluded.conversation,
         run = excluded.run,
         seq = excluded.seq,
         ts = excluded.ts,
         label = excluded.label,
         principal = excluded.principal,
         record = excluded.record`,
    )

    transaction(this.#database, () => {
      for (const record of batch.records) {
        insert.run(
          record.reader,
          record.id,
          record.tenantId,
          record.conversationId,
          record.runId ?? null,
          record.seq,
          record.ts,
          record.type,
          record.principal,
          JSON.stringify(record),
        )
      }
      // Always, even for a batch that produced nothing. A batch with no records
      // in scope still moves the reader forward.
      writeCheckpointRow(this.#database, batch.reader, batch.stream, batch.throughSeq)
    })
  }

  get(reader: string, id: string): AuditRecord | undefined {
    const row = this.#database
      .prepare('SELECT record FROM audit_records WHERE reader = ? AND id = ?')
      .get(reader, id)
    return row === undefined ? undefined : parse(row['record'])
  }

  /**
   * The trail, grouped by reader, then conversation, then run, and within a run
   * by position in its stream. A conversation's own records sort before its
   * runs', because they carry no run at all.
   *
   * Stated rather than left as whatever order the rows went in, because that
   * one depends on which streams were folded when — two hosts with the same
   * trail would read it back differently, and a rebuild would reorder it.
   */
  records(query: AuditQuery = {}): readonly AuditRecord[] {
    const { limit } = query
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const rows = this.#database
      .prepare(
        `SELECT record FROM audit_records
         WHERE (?1 IS NULL OR reader = ?1)
           AND (?2 IS NULL OR tenant = ?2)
           AND (?3 IS NULL OR conversation = ?3)
           AND (?4 IS NULL OR run = ?4)
         ORDER BY reader, conversation, run, seq, rowid
         LIMIT ?5`,
      )
      .all(
        query.reader ?? null,
        query.tenantId ?? null,
        query.conversationId ?? null,
        query.runId ?? null,
        limit ?? -1,
      )
    return rows.map((row) => parse(row['record']))
  }

  /**
   * How many records the query selects, without reading any of them.
   *
   * Worth having on this store in particular. The trail is the table meant to
   * outlive everything else in the file, so it is the one a caller should ask
   * the size of before deciding how much of it to pull back. `limit` is ignored.
   */
  count(query: AuditQuery = {}): number {
    const row = this.#database
      .prepare(
        `SELECT COUNT(*) AS n FROM audit_records
         WHERE (?1 IS NULL OR reader = ?1)
           AND (?2 IS NULL OR tenant = ?2)
           AND (?3 IS NULL OR conversation = ?3)
           AND (?4 IS NULL OR run = ?4)`,
      )
      .get(
        query.reader ?? null,
        query.tenantId ?? null,
        query.conversationId ?? null,
        query.runId ?? null,
      )
    return asInteger(row?.['n'])
  }

  /** Every record held, for parity with the memory store. */
  get size(): number {
    return this.count()
  }
}

/**
 * The rows were written by this build, and the store refuses a database whose
 * version says otherwise, so this trusts the shape rather than re-validating it.
 */
function parse(value: unknown): AuditRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as AuditRecord
}
