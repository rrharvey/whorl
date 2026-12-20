/**
 * A metrics store that keeps its rows in the driver's own database.
 *
 * The rows survive a restart, so `totals` is a query over everything the meter
 * has ever folded rather than over whatever this process happened to see. That
 * also lets the checkpoint be real: a memory store has to either take a fresh
 * reader name every run or claim to save a checkpoint and save none, because a
 * durable checkpoint against rows that vanish means the second start folds
 * nothing while the checkpoint insists it all got read.
 *
 * Rows and checkpoint go in one transaction, and the store says so through
 * `savesCheckpoint`. What that buys is a shorter restart, not a correct total: a
 * row carries the id of the event that closed the span and this store keys on
 * it, so a re-fold overwrites rather than double-counting. Totals stay a query
 * over rows and never state the fold carries, which is what makes the re-fold
 * harmless in the first place.
 *
 * Destroying a conversation does not remove these rows. `destroyConversation`
 * takes the log records and the checkpoints for the streams it names, and knows
 * nothing about this table. So what is left afterwards is a per-conversation
 * spend record under a stand-in id, with no conversation to go with it. Whorl
 * never deletes metrics rows. A host that wants them gone after some time
 * sweeps this table itself.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ConversationId, RunId, TenantId } from '../events/index.js'
import {
  type MetricsBatch,
  type MetricsRecord,
  type MetricsStore,
  type MetricsTotals,
  type TotalsQuery,
} from '../metrics/index.js'
import { totalUp } from '../metrics/store.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asInteger, asText, prepareStoreSchema, transaction, writeCheckpointRow } from './schema.js'

/**
 * Filters for reading metrics rows back from a {@link SqliteMetricsStore}.
 * Every field is optional, and each one narrows the result.
 *
 * @stable
 */
export interface MetricsQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly tenantId?: TenantId
  readonly conversationId?: ConversationId
  /**
   * Rows this run wrote, and no others. Sub-runs are not followed — that walk
   * belongs to {@link SqliteMetricsStore.totals}, which is where a bill is
   * added up.
   */
  readonly runId?: RunId
  /** No default. Left off, this reads every row. */
  readonly limit?: number
}

/**
 * Keeps metrics rows in a SQLite database.
 *
 * @stable
 */
export class SqliteMetricsStore implements MetricsStore {
  /**
   * Set, because {@link SqliteMetricsStore.append} writes the checkpoint row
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
   * Writing through the driver's connection skips the epoch check, which is why
   * the driver warns against it. Nothing written here needs the check: these are
   * this package's own tables, plus the `checkpoints` row, and a reader does not
   * own the stream its position is on.
   */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'metrics_records')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  async append(batch: MetricsBatch): Promise<void> {
    const insert = this.#database.prepare(
      `INSERT INTO metrics_records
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
          record.kind,
          record.principal,
          JSON.stringify(record),
        )
      }
      // Always, even for a batch that produced nothing. A batch with no records
      // in scope still moves the reader forward.
      writeCheckpointRow(this.#database, batch.reader, batch.stream, batch.throughSeq)
    })
  }

  async get(reader: string, id: string): Promise<MetricsRecord | undefined> {
    const row = this.#database
      .prepare('SELECT record FROM metrics_records WHERE reader = ? AND id = ?')
      .get(reader, id)
    return row === undefined ? undefined : parse(row['record'])
  }

  /**
   * Every row the query selects, ordered the same way the audit store's are:
   * reader, then conversation, then run, then position. Note the run and the
   * position come off the record rather than off the stream it was folded from —
   * an expired tool call is recorded from the conversation's stream but names
   * the run whose call it was.
   */
  async records(query: MetricsQuery = {}): Promise<readonly MetricsRecord[]> {
    const { limit } = query
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const rows = this.#database
      .prepare(
        `SELECT record FROM metrics_records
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

  /** How many rows the query selects, reading none of them. `limit` is ignored. */
  async count(query: MetricsQuery = {}): Promise<number> {
    const row = this.#database
      .prepare(
        `SELECT COUNT(*) AS n FROM metrics_records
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

  /**
   * What the query selects, added up.
   *
   * SQL narrows on reader and conversation and nothing else, and then the shared
   * aggregator applies the whole query again over what came back. The reason is
   * `runId`: a run's bill includes the runs beneath it, which are found by
   * walking `parentRunId` from row to row, so a filter applied before that walk
   * can cut the chain. An experiment that ran A, which spawned B with no
   * experiment of its own, which spawned C, would lose C the moment B's rows
   * were filtered out ahead of the walk. Reader and conversation are safe to push
   * down because no chain crosses either one.
   *
   * So a query naming a run but no conversation reads every row for the reader.
   * That is fine for one machine's database and would not be for a real one.
   */
  async totals(query: TotalsQuery = {}): Promise<MetricsTotals> {
    const scoped = await this.records({
      ...(query.reader === undefined ? {} : { reader: query.reader }),
      ...(query.conversationId === undefined ? {} : { conversationId: query.conversationId }),
    })
    return totalUp(scoped, query)
  }
}

/**
 * The rows were written by this build, and the store refuses a database whose
 * version says otherwise, so this trusts the shape rather than re-validating it.
 */
function parse(value: unknown): MetricsRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as MetricsRecord
}
