/**
 * Experiment declarations in the driver's own database.
 *
 * The durable one. `MemoryExperimentStore` loses its declarations when the
 * process ends, and a declaration that does not survive a restart cannot say
 * what a score that outlives it ran under.
 *
 * The version read and the insert go in one transaction. Reading it outside one
 * is the bug the dataset store already has written down: two declares would
 * both read version N, both write N+1, and one of them would vanish.
 *
 * **Never registered with the deletion gate.** This holds configuration, not a
 * copy of anybody's content, and a store of configuration must not be in front
 * of an erasure.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ExperimentDeclaration, ExperimentInput, ExperimentStore } from '../eval/index.js'
import type { ExperimentId } from '../eval/experiment.js'
import { resolveExperiment, wrongTenant } from '../eval/experiment-store.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asInteger, asText, prepareStoreSchema, transaction } from './schema.js'

/**
 * An experiment store that keeps eval experiments in SQLite.
 *
 * @stable
 */
export class SqliteExperimentStore implements ExperimentStore {
  readonly #database: DatabaseSync

  /** Takes the driver so this shares the connection it already holds, not a second one behind its lock. */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'experiments')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise the
  // interface promises rather than throwing past every caller's `catch`.
  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async declare(input: ExperimentInput): Promise<ExperimentDeclaration> {
    return transaction(this.#database, (): ExperimentDeclaration => {
      const previous = this.#newest(input.experimentId)
      if (previous !== undefined && previous.tenantId !== input.tenantId) {
        throw wrongTenant(input.experimentId, input.tenantId)
      }
      const declaration = resolveExperiment(input, (previous?.version ?? 0) + 1)
      this.#database
        .prepare(
          `INSERT INTO experiments (experiment, version, tenant, dataset, declared, record)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          declaration.experimentId,
          declaration.version,
          declaration.tenantId,
          declaration.datasetId,
          declaration.declaredAt,
          JSON.stringify(declaration),
        )
      return declaration
    })
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async experiment(
    experimentId: ExperimentId,
    version?: number,
  ): Promise<ExperimentDeclaration | undefined> {
    if (version === undefined) return this.#newest(experimentId)
    const row = this.#database
      .prepare('SELECT record FROM experiments WHERE experiment = ? AND version = ?')
      .get(experimentId, version)
    return row === undefined ? undefined : decode(row['record'])
  }

  // oxlint-disable-next-line eslint/require-await -- the interface returns a promise
  async versions(experimentId: ExperimentId): Promise<readonly number[]> {
    return this.#database
      .prepare('SELECT version FROM experiments WHERE experiment = ? ORDER BY version')
      .all(experimentId)
      .map((row) => asInteger(row['version']))
  }

  #newest(experimentId: ExperimentId): ExperimentDeclaration | undefined {
    const row = this.#database
      .prepare('SELECT record FROM experiments WHERE experiment = ? ORDER BY version DESC LIMIT 1')
      .get(experimentId)
    return row === undefined ? undefined : decode(row['record'])
  }
}

function decode(value: unknown): ExperimentDeclaration {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as ExperimentDeclaration
}
