/**
 * The store kit, against the Postgres family.
 *
 * Every case lives in `@rrharvey/whorl-testing/stores`, which the SQLite
 * family runs too. This file only says how to make a fresh schema, how to open
 * each store over it, and how to reach the tables directly. Skipped without
 * `WHORL_POSTGRES_URL`, which `pnpm test:postgres` sets.
 */

import { PostgresDriver } from '../index.js'
import { runStoreConformance } from '@rrharvey/whorl-testing/stores'
import { runHostRecordStoreConformance } from '@rrharvey/whorl-testing/stores/advanced'
import { describe } from 'vitest'
import { PostgresAuditStore } from './audit.js'
import { PostgresDatasetStore } from './dataset.js'
import { PostgresEvalStore } from './eval.js'
import { PostgresExecutionStore } from './execution.js'
import { PostgresExperimentStore } from './experiment.js'
import { PostgresHostRecordStore } from './host-records.js'
import { PostgresMetricsStore } from './metrics.js'
import {
  POSTGRES_URL,
  dropSchemasAfterAll,
  freshSchema,
  postgresUrl,
} from './postgres.test-support.js'
import { quotedSchema, transaction } from './schema.js'

describe.skipIf(POSTGRES_URL === undefined)('postgres', () => {
  runStoreConformance<PostgresDriver>('postgres-stores', {
    fresh: () => {
      const schema = freshSchema()
      return Promise.resolve(() =>
        PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
      )
    },

    audit: (driver) => PostgresAuditStore.open(driver),
    metrics: (driver) => PostgresMetricsStore.open(driver),
    eval: (driver) => PostgresEvalStore.open(driver),
    dataset: (driver) => PostgresDatasetStore.open(driver),
    experiment: (driver) => PostgresExperimentStore.open(driver),
    execution: (driver) => PostgresExecutionStore.open(driver),

    // The kit names tables bare, so the driver's schema goes first on the
    // search path for this one transaction and no longer.
    query: (driver, sql) =>
      transaction(driver.pool, async (client) => {
        await client.query(`SET LOCAL search_path TO ${quotedSchema(driver)}`)
        const result = await client.query<Record<string, unknown>>(sql)
        return result.rows
      }),

    setStoreVersion: async (driver, version) => {
      await driver.pool.query(
        `UPDATE ${quotedSchema(driver)}.projection_meta SET version = $1 WHERE id = 1`,
        [version],
      )
    },

    // No `setDriverVersion`. These stores save checkpoints through the driver
    // package's own `saveCheckpointWith`, so they hold no copy of the driver's
    // schema to fall out of step with. The driver refuses a schema of another
    // version itself, at connect.
  })

  runHostRecordStoreConformance<PostgresDriver>('postgres-stores', {
    fresh: () => {
      const schema = freshSchema()
      return Promise.resolve(() =>
        PostgresDriver.connect({ connectionString: postgresUrl(), schema }),
      )
    },
    open: (driver) => PostgresHostRecordStore.open(driver),
    close: (driver) => driver.close(),
  })
})

dropSchemasAfterAll()
