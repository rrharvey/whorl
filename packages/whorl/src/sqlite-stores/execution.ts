/**
 * Experiment executions in the driver's own database.
 *
 * The durable one, and the reason it matters more than most stores here: this
 * row is the only place that says a variant was abandoned. A variant given up on
 * after its first runs all failed is characterized by runs that never started,
 * and there is no event for a run that never started — so nobody can work it out
 * later from the log or from the scores. Lose this row and an abandoned variant
 * is indistinguishable from one that ran everything and lost.
 *
 * Written when an experiment starts and again when it stops, keyed on the ref its
 * runs carry, so the second write replaces the first rather than doubling it. A
 * process that dies mid-experiment leaves a row saying `running`, which is
 * itself worth having: money was spent and nothing says the experiment finished.
 *
 * **Never registered with the deletion gate.** This is bookkeeping about
 * configuration, not a copy of anybody's content.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ExecutionStore, ExperimentExecution } from '../eval/index.js'
import type { ExperimentId } from '../eval/experiment.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asText, prepareStoreSchema } from './schema.js'

/**
 * An execution store that keeps eval executions in SQLite.
 *
 * @stable
 */
export class SqliteExecutionStore implements ExecutionStore {
  readonly #database: DatabaseSync

  /** Takes the driver so this shares the connection it already holds, not a second one behind its lock. */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'experiment_executions')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async record(execution: ExperimentExecution): Promise<void> {
    this.#database
      .prepare(
        `INSERT INTO experiment_executions
           (experiment_ref, experiment, version, tenant, state, started, ended, record)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (experiment_ref) DO UPDATE SET
           state = excluded.state,
           ended = excluded.ended,
           record = excluded.record`,
      )
      .run(
        execution.experimentRef,
        execution.experimentId,
        execution.declarationVersion,
        execution.tenantId,
        execution.state,
        execution.startedAt,
        execution.endedAt ?? null,
        JSON.stringify(execution),
      )
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async execution(experimentRef: string): Promise<ExperimentExecution | undefined> {
    const row = this.#database
      .prepare('SELECT record FROM experiment_executions WHERE experiment_ref = ?')
      .get(experimentRef)
    return row === undefined ? undefined : decode(row['record'])
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async executions(experimentId: ExperimentId): Promise<readonly ExperimentExecution[]> {
    return this.#database
      .prepare(
        'SELECT record FROM experiment_executions WHERE experiment = ? ORDER BY started, rowid',
      )
      .all(experimentId)
      .map((row) => decode(row['record']))
  }
}

/**
 * The rows were written by this build, and the store refuses a database whose
 * version says otherwise, so this trusts the shape rather than re-validating it.
 */
function decode(value: unknown): ExperimentExecution {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as ExperimentExecution
}
