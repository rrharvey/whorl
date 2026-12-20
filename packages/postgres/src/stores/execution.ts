/**
 * Experiment executions in the Postgres database the log lives in.
 *
 * This row is the only place that says a variant was abandoned. A variant given
 * up on after its first runs all failed is characterized by runs that never
 * started, and no event records a run that never started. Lose this row and an
 * abandoned variant looks the same as one that ran everything and lost.
 *
 * Written when an experiment starts and again when it stops, keyed on the ref
 * its runs carry, so the second write replaces the first. A process that dies
 * mid-experiment leaves a row saying `running`, which is itself worth having:
 * money was spent and nothing says the experiment finished.
 *
 * **Never registered with the deletion gate.** This is bookkeeping about
 * configuration, not a copy of anybody's content.
 */

import type { ExecutionStore, ExperimentExecution } from '@rrharvey/whorl/eval'
import type { ExperimentId } from '@rrharvey/whorl/eval/advanced'
import type { PostgresDriver } from '../index.js'
import { parse } from './records.js'
import { prepareStoreSchema, quotedSchema } from './schema.js'

/**
 * An execution store that keeps eval executions in Postgres.
 *
 * @stable
 */
export class PostgresExecutionStore implements ExecutionStore {
  readonly #driver: PostgresDriver
  readonly #s: string

  /** Creates the table if it is missing, and refuses one written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresExecutionStore> {
    await prepareStoreSchema(driver, 'experiment_executions')
    return new PostgresExecutionStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
    this.#s = quotedSchema(driver)
  }

  async record(execution: ExperimentExecution): Promise<void> {
    await this.#driver.pool.query(
      `INSERT INTO ${this.#s}.experiment_executions
         (experiment_ref, experiment, version, tenant, state, started, ended, record)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (experiment_ref) DO UPDATE SET
         state = excluded.state,
         ended = excluded.ended,
         record = excluded.record`,
      [
        execution.experimentRef,
        execution.experimentId,
        execution.declarationVersion,
        execution.tenantId,
        execution.state,
        execution.startedAt,
        execution.endedAt ?? null,
        JSON.stringify(execution),
      ],
    )
  }

  async execution(experimentRef: string): Promise<ExperimentExecution | undefined> {
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.experiment_executions WHERE experiment_ref = $1`,
      [experimentRef],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : parse<ExperimentExecution>(row.record)
  }

  async executions(experimentId: ExperimentId): Promise<readonly ExperimentExecution[]> {
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.experiment_executions
       WHERE experiment = $1 ORDER BY started, inserted`,
      [experimentId],
    )
    return result.rows.map((row) => parse<ExperimentExecution>(row.record))
  }
}
