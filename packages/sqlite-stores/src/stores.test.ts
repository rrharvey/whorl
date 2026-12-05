/**
 * The store kit, against the SQLite family.
 *
 * Every case lives in `@rrharvey/whorl-store-conformance`, which the Postgres
 * family runs too. This file only says how to make a fresh database file, how
 * to open each store over it, and how to reach the tables directly.
 *
 * These stores answer reads synchronously, because `node:sqlite` does. The kit
 * speaks promises, so each read is wrapped in one here. The wrapper turns a
 * synchronous throw into a rejection, which is what the kit's cases expect.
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

  audit: promised((driver: SqliteDriver) => {
    const store = new SqliteAuditStore(driver)
    return {
      savesCheckpoint: store.savesCheckpoint,
      append: (batch) => store.append(batch),
      get: promised((reader: string, id: string) => store.get(reader, id)),
      records: promised((query?: Parameters<SqliteAuditStore['records']>[0]) =>
        store.records(query),
      ),
      count: promised((query?: Parameters<SqliteAuditStore['count']>[0]) => store.count(query)),
    }
  }),

  metrics: promised((driver: SqliteDriver) => {
    const store = new SqliteMetricsStore(driver)
    return {
      savesCheckpoint: store.savesCheckpoint,
      append: (batch) => store.append(batch),
      get: promised((reader: string, id: string) => store.get(reader, id)),
      records: promised((query?: Parameters<SqliteMetricsStore['records']>[0]) =>
        store.records(query),
      ),
      count: promised(() => store.size),
      totals: promised((query?: Parameters<SqliteMetricsStore['totals']>[0]) =>
        store.totals(query),
      ),
    }
  }),

  eval: promised((driver: SqliteDriver) => {
    const store = new SqliteEvalStore(driver)
    return {
      savesCheckpoint: store.savesCheckpoint,
      append: (batch) => store.append(batch),
      records: promised((query?: Parameters<SqliteEvalStore['records']>[0]) =>
        store.records(query),
      ),
      count: promised(() => store.size),
      summarize: promised((query?: Parameters<SqliteEvalStore['summarize']>[0]) =>
        store.summarize(query),
      ),
      distributions: promised(
        (
          execution: Parameters<SqliteEvalStore['distributions']>[0],
          query?: Parameters<SqliteEvalStore['distributions']>[1],
        ) => store.distributions(execution, query),
      ),
    }
  }),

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
