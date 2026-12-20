/**
 * Experiment declarations in the Postgres database the log lives in.
 *
 * A declaration that does not survive a restart cannot say what a score that
 * outlives it ran under, so this is the durable one.
 *
 * The version read and the insert go in one transaction, under an advisory
 * lock named for the experiment. An advisory lock is a named lock Postgres
 * holds for whoever asks, with no row behind it. It is needed because the
 * first declaration has no row to lock, and two declarations racing without it
 * would both read "no versions yet" and both claim version 1.
 *
 * **Never registered with the deletion gate.** This holds configuration, not a
 * copy of anybody's content.
 */

import type { ExperimentDeclaration, ExperimentInput, ExperimentStore } from '@rrharvey/whorl/eval'
import type { ExperimentId } from '@rrharvey/whorl/eval/advanced'
import { resolveExperiment, wrongTenant } from '@rrharvey/whorl/eval/advanced'
import type { PostgresDriver } from '../index.js'
import { parse } from './records.js'
import { prepareStoreSchema, quotedSchema, transaction, type Queryable } from './schema.js'

/**
 * An experiment store that keeps eval experiments in Postgres.
 *
 * @stable
 */
export class PostgresExperimentStore implements ExperimentStore {
  readonly #driver: PostgresDriver
  readonly #s: string

  /** Creates the table if it is missing, and refuses one written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresExperimentStore> {
    await prepareStoreSchema(driver, 'experiments')
    return new PostgresExperimentStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
    this.#s = quotedSchema(driver)
  }

  declare(input: ExperimentInput): Promise<ExperimentDeclaration> {
    return transaction(this.#driver.pool, async (client): Promise<ExperimentDeclaration> => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `whorl experiment ${this.#driver.schema} ${input.experimentId}`,
      ])
      const previous = await this.#newest(client, input.experimentId)
      if (previous !== undefined && previous.tenantId !== input.tenantId) {
        throw wrongTenant(input.experimentId, input.tenantId)
      }
      const declaration = resolveExperiment(input, (previous?.version ?? 0) + 1)
      await client.query(
        `INSERT INTO ${this.#s}.experiments (experiment, version, tenant, dataset, declared, record)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          declaration.experimentId,
          declaration.version,
          declaration.tenantId,
          declaration.datasetId,
          declaration.declaredAt,
          JSON.stringify(declaration),
        ],
      )
      return declaration
    })
  }

  async experiment(
    experimentId: ExperimentId,
    version?: number,
  ): Promise<ExperimentDeclaration | undefined> {
    if (version === undefined) return this.#newest(this.#driver.pool, experimentId)
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.experiments WHERE experiment = $1 AND version = $2`,
      [experimentId, version],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : parse<ExperimentDeclaration>(row.record)
  }

  async versions(experimentId: ExperimentId): Promise<readonly number[]> {
    const result = await this.#driver.pool.query<{ version: number }>(
      `SELECT version FROM ${this.#s}.experiments WHERE experiment = $1 ORDER BY version`,
      [experimentId],
    )
    return result.rows.map((row) => row.version)
  }

  async #newest(
    queryable: Queryable,
    experimentId: ExperimentId,
  ): Promise<ExperimentDeclaration | undefined> {
    const result = await queryable.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.experiments
       WHERE experiment = $1 ORDER BY version DESC LIMIT 1`,
      [experimentId],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : parse<ExperimentDeclaration>(row.record)
  }
}
