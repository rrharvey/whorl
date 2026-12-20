import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { SchemaMigration } from '../log/migration.js'
import { SqliteDriver } from '../sqlite/driver.js'
import { SqliteMetricsStore } from './metrics.js'
import { migrateStoreTables, transaction } from './schema.js'

// The store tables have had one shape so far, so this adds a made-up version 2
// that gives `metrics_records` a `note` column, and opens version 1 tables with it.
const ADD_NOTE: SchemaMigration<DatabaseSync> = {
  version: 2,
  description: 'add a note to each metrics row',
  up: (database) =>
    database.exec("ALTER TABLE metrics_records ADD COLUMN note TEXT NOT NULL DEFAULT ''"),
}

function storeVersion(database: DatabaseSync): number {
  return Number(
    database.prepare('SELECT version FROM projection_meta WHERE id = 1').get()?.['version'],
  )
}

describe('opening older SQLite store tables', () => {
  it('runs the migrations they need', async () => {
    const driver = new SqliteDriver({ path: ':memory:' })
    expect(new SqliteMetricsStore(driver)).toBeInstanceOf(SqliteMetricsStore)
    expect(storeVersion(driver.database)).toBe(1)

    transaction(driver.database, () => migrateStoreTables(driver.database, 2, [ADD_NOTE]))

    expect(storeVersion(driver.database)).toBe(2)
    const columns = driver.database.prepare('PRAGMA table_info(metrics_records)').all()
    expect(columns.map((column) => column['name'])).toContain('note')
    await driver.close()
  })

  it('refuses tables a newer version wrote', async () => {
    const driver = new SqliteDriver({ path: ':memory:' })
    expect(new SqliteMetricsStore(driver)).toBeInstanceOf(SqliteMetricsStore)
    transaction(driver.database, () => migrateStoreTables(driver.database, 2, [ADD_NOTE]))

    expect(() => new SqliteMetricsStore(driver)).toThrow(/newer than this build's 1/)
    await driver.close()
  })

  it('rolls a failed step back', async () => {
    const driver = new SqliteDriver({ path: ':memory:' })
    expect(new SqliteMetricsStore(driver)).toBeInstanceOf(SqliteMetricsStore)
    const broken: SchemaMigration<DatabaseSync> = {
      ...ADD_NOTE,
      up: (database) => {
        database.exec("ALTER TABLE metrics_records ADD COLUMN note TEXT NOT NULL DEFAULT ''")
        throw new Error('disk full')
      },
    }
    expect(() =>
      transaction(driver.database, () => migrateStoreTables(driver.database, 2, [broken])),
    ).toThrow(/store migration to version 2/)
    expect(storeVersion(driver.database)).toBe(1)
    await driver.close()
  })
})
