/**
 * A score store that keeps its rows in the driver's own database.
 *
 * Scores survive a restart here, which is the whole reason this exists:
 * `MemoryEvalStore` keeps its rows for exactly as long as the process, and a
 * reader that cannot show what it kept must not be registered with the deletion
 * gate or paired with a durable checkpoint. With this store the scoring
 * projection can be both.
 *
 * Rows and checkpoint go in one transaction, and the store says so through
 * `savesCheckpoint`. As with the other two stores that buys a shorter restart
 * rather than a correct answer: a row is keyed on the event that closed the run,
 * so folding the same run again overwrites instead of doubling.
 *
 * There is no rollup table and there will not be one. How coarse a summary is,
 * and how long it is kept, are answers about one deployment, and a summary is
 * the hardest thing to change your mind about because the detail it replaced is
 * gone. So the rows carry what a host needs to group them itself — the source
 * event, the timestamp, the tenant, conversation, trace and run ids, the run's
 * kind, and its parent — and an hourly average is a query somebody writes.
 *
 * Destroying a conversation does not remove these rows. `destroyConversation`
 * takes the log records and the checkpoints for the streams it names and knows
 * nothing about this table, so what is left afterwards is a set of scores under
 * a stand-in id with no conversation to go with them. A host that has decided how
 * long scores live sweeps this table itself.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ConversationId, RunId, TenantId } from '../events/index.js'
import {
  type DistributionQuery,
  type EvalStore,
  type ExperimentExecution,
  type ScoreBatch,
  type ScoreQuery,
  type ScoreRecord,
  type ScoreSummary,
  type VariantDistribution,
} from '../eval/index.js'
import { distributionsOf } from '../eval/distribution.js'
import { summarize as summarizeRecords } from '../eval/store.js'
import type { RunKind } from '../run/index.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asInteger, asText, prepareStoreSchema, transaction, writeCheckpointRow } from './schema.js'

/**
 * Filters for reading scores back from a {@link SqliteEvalStore}. Every field
 * is optional, and each one narrows the result.
 *
 * @stable
 */
export interface EvalQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly tenantId?: TenantId
  readonly conversationId?: ConversationId
  /** Scores of this run, and no others. A sub-run's scores are its own. */
  readonly runId?: RunId
  readonly scorerId?: string
  readonly runKind?: RunKind
  readonly experimentRef?: string
  /** One variant's rows. The baseline's are under its own reserved id, never under none. */
  readonly variantId?: string
  /** One case's rows, across however many trials ran it. */
  readonly caseRef?: string
  /** No default. Left off, this reads every row. */
  readonly limit?: number
}

/**
 * Keeps eval scores in a SQLite database.
 *
 * @stable
 */
export class SqliteEvalStore implements EvalStore {
  /**
   * Set, because {@link SqliteEvalStore.append} writes the checkpoint row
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
    prepareStoreSchema(this.#database, 'eval_records')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  async append(batch: ScoreBatch): Promise<void> {
    const insert = this.#database.prepare(
      `INSERT INTO eval_records
         (reader, id, source_event, scorer, scorer_version, tenant, conversation, trace,
          run, parent_run, run_kind, principal, seq, ts, state, value, passed, experiment,
          case_ref, variant, trial_index, record)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (reader, source_event, scorer, scorer_version) DO UPDATE SET
         tenant = excluded.tenant,
         conversation = excluded.conversation,
         trace = excluded.trace,
         run = excluded.run,
         parent_run = excluded.parent_run,
         run_kind = excluded.run_kind,
         principal = excluded.principal,
         seq = excluded.seq,
         ts = excluded.ts,
         state = excluded.state,
         value = excluded.value,
         passed = excluded.passed,
         experiment = excluded.experiment,
         case_ref = excluded.case_ref,
         variant = excluded.variant,
         trial_index = excluded.trial_index,
         record = excluded.record`,
    )

    transaction(this.#database, () => {
      for (const record of batch.records) {
        const { outcome } = record
        insert.run(
          record.reader,
          record.id,
          record.sourceEventId,
          record.scorerId,
          record.scorerVersion,
          record.tenantId,
          record.conversationId,
          record.traceId,
          record.runId,
          record.parentRunId ?? null,
          record.runKind,
          record.principal,
          record.seq,
          record.ts,
          outcome.state,
          // Empty rather than zero when the scorer threw. A zero and a missing
          // score are the same thing to an average, and they must not be.
          outcome.state === 'scored' ? outcome.value : null,
          outcome.state === 'scored' && outcome.passed !== undefined
            ? Number(outcome.passed)
            : null,
          record.experimentRef ?? null,
          record.caseRef ?? null,
          record.variantId ?? null,
          record.trialIndex ?? null,
          JSON.stringify(record),
        )
      }
      // Always, even for a batch that produced nothing. A run nobody had a
      // scorer for still moves the reader forward.
      writeCheckpointRow(this.#database, batch.reader, batch.stream, batch.throughSeq)
    })
  }

  async get(reader: string, id: string): Promise<ScoreRecord | undefined> {
    const row = this.#database
      .prepare('SELECT record FROM eval_records WHERE reader = ? AND id = ?')
      .get(reader, id)
    return row === undefined ? undefined : parse(row['record'])
  }

  /**
   * Every row the query selects, ordered by reader, then conversation, then run,
   * then scorer and its version. Two versions of one scorer over one run sit
   * next to each other and the older one comes first.
   *
   * Stated rather than left as whatever order the rows went in, because that one
   * depends on which streams were folded when — two hosts holding the same
   * scores would read them back differently, and a rebuild would reorder them.
   *
   * Sub-runs are included. A compaction that failed is a real fact, and it is
   * {@link SqliteEvalStore.summarize} that leaves them out by default.
   */
  async records(query: EvalQuery = {}): Promise<readonly ScoreRecord[]> {
    const { limit } = query
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const rows = this.#database
      .prepare(
        `SELECT record FROM eval_records
         WHERE (?1 IS NULL OR reader = ?1)
           AND (?2 IS NULL OR tenant = ?2)
           AND (?3 IS NULL OR conversation = ?3)
           AND (?4 IS NULL OR run = ?4)
           AND (?5 IS NULL OR scorer = ?5)
           AND (?6 IS NULL OR run_kind = ?6)
           AND (?7 IS NULL OR experiment = ?7)
           AND (?8 IS NULL OR variant = ?8)
           AND (?9 IS NULL OR case_ref = ?9)
         ORDER BY reader, conversation, run, scorer, scorer_version, rowid
         LIMIT ?10`,
      )
      .all(
        query.reader ?? null,
        query.tenantId ?? null,
        query.conversationId ?? null,
        query.runId ?? null,
        query.scorerId ?? null,
        query.runKind ?? null,
        query.experimentRef ?? null,
        query.variantId ?? null,
        query.caseRef ?? null,
        limit ?? -1,
      )
    return rows.map((row) => parse(row['record']))
  }

  /** How many rows the store holds. */
  async count(): Promise<number> {
    return asInteger(this.#database.prepare('SELECT COUNT(*) AS n FROM eval_records').get()?.['n'])
  }

  /**
   * What the query selects, grouped by scorer and version.
   *
   * SQL narrows on everything except sub-runs, and then the same aggregator the
   * memory store uses adds up what came back. Reusing it is the point: a mean
   * written here in SQL would be a second answer to "what counts as scored", and
   * the two would drift. Sub-runs are left to it because that is where the
   * default lives.
   */
  async summarize(query: ScoreQuery = {}): Promise<readonly ScoreSummary[]> {
    return summarizeRecords(await this.records(narrow(query)), query)
  }

  /**
   * One execution's results, per variant and per case.
   *
   * SQL narrows to the experiment and the same aggregator the memory store uses
   * groups what came back — for the reason {@link SqliteEvalStore.summarize}
   * reuses one too. A variance written here in SQL would be a second answer to
   * "what counts as scored", and the two would drift.
   */
  async distributions(
    execution: ExperimentExecution,
    query: DistributionQuery = {},
  ): Promise<readonly VariantDistribution[]> {
    return distributionsOf(
      execution,
      await this.records({ ...narrow(query), experimentRef: execution.experimentRef }),
      query,
    )
  }
}

/** The parts of a score query SQL can answer. Sub-runs are left to the aggregator. */
function narrow(query: ScoreQuery | DistributionQuery): EvalQuery {
  const wider: ScoreQuery = query
  return {
    ...(wider.reader === undefined ? {} : { reader: wider.reader }),
    ...(wider.conversationId === undefined ? {} : { conversationId: wider.conversationId }),
    ...(wider.scorerId === undefined ? {} : { scorerId: wider.scorerId }),
    ...(wider.runKind === undefined ? {} : { runKind: wider.runKind }),
    ...(wider.experimentRef === undefined ? {} : { experimentRef: wider.experimentRef }),
    ...(wider.variantId === undefined ? {} : { variantId: wider.variantId }),
    ...(wider.caseRef === undefined ? {} : { caseRef: wider.caseRef }),
  }
}

/**
 * The rows were written by this build, and the store refuses a database whose
 * version says otherwise, so this trusts the shape rather than re-validating it.
 */
function parse(value: unknown): ScoreRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as ScoreRecord
}
