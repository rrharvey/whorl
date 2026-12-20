/**
 * The store kit, against the SQLite family.
 *
 * Every case lives in `@rrharvey/whorl-store-conformance`, which the Postgres
 * family runs too. This file only says how to make a fresh database file, how
 * to open each store over it, and how to reach the tables directly.
 *
 * The kit's own setup steps, such as reaching a table directly, are
 * synchronous over `node:sqlite`, so each is wrapped in a promise here. The
 * wrapper turns a synchronous throw into a rejection.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import {
  runHostRecordStoreConformance,
  runStoreConformance,
} from '@rrharvey/whorl-store-conformance'
import { afterAll } from 'vitest'
import { SqliteAuditStore } from './audit.js'
import { SqliteDatasetStore } from './dataset.js'
import { SqliteEvalStore } from './eval.js'
import { SqliteExecutionStore } from './execution.js'
import { SqliteExperimentStore } from './experiment.js'
import { SqliteHostRecordStore } from './host-records.js'
import { SqliteMetricsStore } from './metrics.js'

/** A synchronous call as a promise, with a throw turned into a rejection. */
function promised<TArgs extends unknown[], TResult>(
  call: (...args: TArgs) => TResult,
): (...args: TArgs) => Promise<TResult> {
  return (...args) => {
    try {
      return Promise.resolve(call(...args))
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

const directories: string[] = []

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true })
})

runStoreConformance<SqliteDriver>('sqlite-stores', {
  fresh: () => {
    const directory = mkdtempSync(join(tmpdir(), 'whorl-stores-'))
    directories.push(directory)
    const path = join(directory, 'whorl.db')
    return Promise.resolve(() => Promise.resolve(new SqliteDriver({ path })))
  },

  audit: promised((driver: SqliteDriver) => new SqliteAuditStore(driver)),
  metrics: promised((driver: SqliteDriver) => new SqliteMetricsStore(driver)),
  eval: promised((driver: SqliteDriver) => new SqliteEvalStore(driver)),

  dataset: promised((driver: SqliteDriver) => new SqliteDatasetStore(driver)),
  experiment: promised((driver: SqliteDriver) => new SqliteExperimentStore(driver)),
  execution: promised((driver: SqliteDriver) => new SqliteExecutionStore(driver)),

  query: promised((driver: SqliteDriver, sql: string) => driver.database.prepare(sql).all()),

  setStoreVersion: promised((driver: SqliteDriver, version: number) => {
    driver.database.prepare('UPDATE projection_meta SET version = ? WHERE id = 1').run(version)
  }),

  setDriverVersion: promised((driver: SqliteDriver, version: number) => {
    driver.database.exec(`PRAGMA user_version = ${version}`)
  }),
})

runHostRecordStoreConformance<SqliteDriver>('sqlite-stores', {
  fresh: () => {
    const directory = mkdtempSync(join(tmpdir(), 'whorl-host-records-'))
    directories.push(directory)
    const path = join(directory, 'whorl.db')
    return Promise.resolve(() => Promise.resolve(new SqliteDriver({ path })))
  },
  open: promised((driver: SqliteDriver) => new SqliteHostRecordStore(driver)),
  close: (driver) => driver.close(),
})
