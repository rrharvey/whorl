/**
 * A score store that keeps its rows in the Postgres database the log lives in.
 *
 * Scores survive a restart here, so the scoring projection can be registered
 * with the deletion gate and paired with a durable checkpoint. Rows and
 * checkpoint go in one transaction, and a row is keyed on the event that closed
 * the run, so scoring the same run again overwrites and doubles nothing.
 *
 * There is no rollup table. How coarse a summary is, and how long it is kept,
 * are answers about one deployment. So the rows carry what a host needs to
 * group them itself, and an hourly average is a query somebody writes.
 *
 * Destroying a conversation does not remove these rows, the same as the other
 * two. A host that has decided how long scores live sweeps this table itself.
 */

import {
  type DistributionQuery,
  type EvalStore,
  type ExperimentExecution,
  type ScoreBatch,
  type ScoreQuery,
  type ScoreRecord,
  type ScoreSummary,
  type VariantDistribution,
} from '@rrharvey/whorl/eval'
import { distributionsOf, summarize as summarizeRecords } from '@rrharvey/whorl/eval/advanced'
import type { ConversationId, RunId, TenantId } from '@rrharvey/whorl/events'
import { saveCheckpointWith, type PostgresDriver } from '../index.js'
import type { RunKind } from '@rrharvey/whorl/run'
import { parse } from './records.js'
import {
  asInteger,
  checkLimit,
  lastPerKey,
  prepareStoreSchema,
  quotedSchema,
  transaction,
} from './schema.js'

/**
 * Which score rows to read from the Postgres eval store.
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
 * The eval store on Postgres. It writes score rows and the reader's position in
 * one transaction.
 *
 * @stable
 */
export class PostgresEvalStore implements EvalStore {
  /**
   * Set, because {@link PostgresEvalStore.append} writes the checkpoint row
   * itself. The projection above then writes none.
   */
  readonly savesCheckpoint = true

  readonly #driver: PostgresDriver

  /** Creates the table if it is missing, and refuses one written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresEvalStore> {
    await prepareStoreSchema(driver, 'eval_records')
    return new PostgresEvalStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
  }

  async append(batch: ScoreBatch): Promise<void> {
    const s = quotedSchema(this.#driver)
    const rows = lastPerKey(batch.records, (record) =>
      [record.reader, record.sourceEventId, record.scorerId, record.scorerVersion].join('\u0000'),
    )
    await transaction(this.#driver.pool, async (client) => {
      if (rows.length > 0) {
        await client.query(
          `INSERT INTO ${s}.eval_records
             (reader, id, source_event, scorer, scorer_version, tenant, conversation, trace,
              run, parent_run, run_kind, principal, seq, ts, state, value, passed, experiment,
              case_ref, variant, trial_index, record)
           SELECT * FROM unnest(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::integer[], $6::text[],
             $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[],
             $13::bigint[], $14::bigint[], $15::text[], $16::double precision[],
             $17::boolean[], $18::text[], $19::text[], $20::text[], $21::integer[],
             $22::text[])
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
          [
            rows.map((record) => record.reader),
            rows.map((record) => record.id),
            rows.map((record) => record.sourceEventId),
            rows.map((record) => record.scorerId),
            rows.map((record) => record.scorerVersion),
            rows.map((record) => record.tenantId),
            rows.map((record) => record.conversationId),
            rows.map((record) => record.traceId),
            rows.map((record) => record.runId),
            rows.map((record) => record.parentRunId ?? null),
            rows.map((record) => record.runKind),
            rows.map((record) => record.principal),
            rows.map((record) => record.seq),
            rows.map((record) => record.ts),
            rows.map((record) => record.outcome.state),
            // Empty, never zero, when the scorer threw. A zero and a missing
            // score are the same thing to an average, and they must not be.
            rows.map(({ outcome }) => (outcome.state === 'scored' ? outcome.value : null)),
            rows.map(({ outcome }) =>
              outcome.state === 'scored' && outcome.passed !== undefined ? outcome.passed : null,
            ),
            rows.map((record) => record.experimentRef ?? null),
            rows.map((record) => record.caseRef ?? null),
            rows.map((record) => record.variantId ?? null),
            rows.map((record) => record.trialIndex ?? null),
            rows.map((record) => JSON.stringify(record)),
          ],
        )
      }
      // Always, even for a batch that produced nothing. A run nobody had a
      // scorer for still moves the reader forward.
      await saveCheckpointWith(
        client,
        this.#driver.schema,
        batch.reader,
        batch.stream,
        batch.throughSeq,
      )
    })
  }

  async get(reader: string, id: string): Promise<ScoreRecord | undefined> {
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${quotedSchema(this.#driver)}.eval_records WHERE reader = $1 AND id = $2`,
      [reader, id],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : parse<ScoreRecord>(row.record)
  }

  /**
   * Every row the query selects, ordered by reader, then conversation, then
   * run, then scorer and its version. Two versions of one scorer over one run
   * sit next to each other and the older one comes first.
   *
   * Sub-runs are included. It is {@link PostgresEvalStore.summarize} that
   * leaves them out by default.
   */
  async records(query: EvalQuery = {}): Promise<readonly ScoreRecord[]> {
    const limit = checkLimit(query.limit)
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${quotedSchema(this.#driver)}.eval_records
       WHERE ($1::text IS NULL OR reader = $1)
         AND ($2::text IS NULL OR tenant = $2)
         AND ($3::text IS NULL OR conversation = $3)
         AND ($4::text IS NULL OR run = $4)
         AND ($5::text IS NULL OR scorer = $5)
         AND ($6::text IS NULL OR run_kind = $6)
         AND ($7::text IS NULL OR experiment = $7)
         AND ($8::text IS NULL OR variant = $8)
         AND ($9::text IS NULL OR case_ref = $9)
       ORDER BY reader, conversation, run, scorer, scorer_version, inserted
       LIMIT $10`,
      [
        query.reader ?? null,
        query.tenantId ?? null,
        query.conversationId ?? null,
        query.runId ?? null,
        query.scorerId ?? null,
        query.runKind ?? null,
        query.experimentRef ?? null,
        query.variantId ?? null,
        query.caseRef ?? null,
        limit,
      ],
    )
    return result.rows.map((row) => parse<ScoreRecord>(row.record))
  }

  /** How many rows the store holds. */
  async count(): Promise<number> {
    const result = await this.#driver.pool.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM ${quotedSchema(this.#driver)}.eval_records`,
    )
    return asInteger(result.rows[0]?.n)
  }

  /**
   * What the query selects, grouped by scorer and version.
   *
   * SQL narrows on everything except sub-runs, and then the same aggregator the
   * memory store uses adds up what came back. A mean written here in SQL would
   * be a second answer to "what counts as scored", and the two would drift.
   */
  async summarize(query: ScoreQuery = {}): Promise<readonly ScoreSummary[]> {
    return summarizeRecords(await this.records(narrow(query)), query)
  }

  /**
   * One execution's results, per variant and per case, grouped by the same
   * aggregator the memory store uses, for the reason
   * {@link PostgresEvalStore.summarize} gives.
   */
  async distributions(
    execution: ExperimentExecution,
    query: DistributionQuery = {},
  ): Promise<readonly VariantDistribution[]> {
    const rows = await this.records({ ...narrow(query), experimentRef: execution.experimentRef })
    return distributionsOf(execution, rows, query)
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
