import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationId, tenantId } from '../events/index.js'
import { migrationsToRun, type SchemaMigration } from '../log/migration.js'
import type { StreamId } from '../log/stream.js'
import { migrateSqliteSchema, SqliteDriver } from './driver.js'

const STREAM: StreamId = {
  scope: 'conversation',
  tenantId: tenantId('notes-app'),
  conversationId: conversationId('conv_1'),
}

// The tables have had one shape so far, so these tests add a made-up version 2
// that gives `streams` a `label` column, and open a version 1 file with it.
const ADD_LABEL: SchemaMigration<DatabaseSync> = {
  version: 2,
  description: 'add a label to each stream',
  up: (database) => database.exec("ALTER TABLE streams ADD COLUMN label TEXT NOT NULL DEFAULT ''"),
}

let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'whorl-migration-'))
  path = join(dir, 'whorl.db')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

async function writeVersionOne(): Promise<void> {
  const driver = new SqliteDriver({ path })
  const { handle } = await driver.open(STREAM)
  await handle.append([{ seq: 1, bytes: new TextEncoder().encode('{"type":"note"}') }])
  await handle.close()
  await driver.close()
}

function userVersion(database: DatabaseSync): number {
  return Number(database.prepare('PRAGMA user_version').get()?.['user_version'])
}

describe('opening an older SQLite file', () => {
  it('runs the migrations it needs and keeps every record', async () => {
    await writeVersionOne()
    const database = new DatabaseSync(path)
    migrateSqliteSchema(database, path, 2, [ADD_LABEL])

    expect(userVersion(database)).toBe(2)
    const columns = database.prepare('PRAGMA table_info(streams)').all()
    expect(columns.map((column) => column['name'])).toContain('label')
    expect(database.prepare('SELECT count(*) AS n FROM records').get()?.['n']).toBe(1)
    database.close()
  })

  it('leaves the file at its version when a step fails', async () => {
    await writeVersionOne()
    const database = new DatabaseSync(path)
    const broken: SchemaMigration<DatabaseSync> = {
      version: 2,
      description: 'a step that fails halfway',
      up: (db) => {
        db.exec("ALTER TABLE streams ADD COLUMN label TEXT NOT NULL DEFAULT ''")
        throw new Error('disk full')
      },
    }
    expect(() => migrateSqliteSchema(database, path, 2, [broken])).toThrow(
      /migration to schema version 2 \(a step that fails halfway\) failed/,
    )
    expect(userVersion(database)).toBe(1)
    const columns = database.prepare('PRAGMA table_info(streams)').all()
    expect(columns.map((column) => column['name'])).not.toContain('label')
    database.close()
  })

  it('refuses a file a newer schema wrote', async () => {
    await writeVersionOne()
    const database = new DatabaseSync(path)
    migrateSqliteSchema(database, path, 2, [ADD_LABEL])
    database.close()

    expect(() => new SqliteDriver({ path })).toThrow(/newer than this build's 1/)
  })

  it('creates a new file at the current version without running any migration', () => {
    const database = new DatabaseSync(':memory:')
    const never: SchemaMigration<DatabaseSync> = {
      version: 2,
      description: 'must not run on a new file',
      up: () => {
        throw new Error('ran on a new file')
      },
    }
    migrateSqliteSchema(database, ':memory:', 2, [never])
    expect(userVersion(database)).toBe(2)
    database.close()
  })
})

describe('migrationsToRun', () => {
  it('lists the steps between the two versions in order', () => {
    const three = { ...ADD_LABEL, version: 3, description: 'three' }
    expect(migrationsToRun([three, ADD_LABEL], 1, 3, 'db').map((step) => step.version)).toEqual([
      2, 3,
    ])
    expect(migrationsToRun([three, ADD_LABEL], 3, 3, 'db')).toEqual([])
  })

  it('refuses a gap', () => {
    expect(() => migrationsToRun([ADD_LABEL], 1, 3, 'db')).toThrow(/no migration to version 3/)
  })
})
