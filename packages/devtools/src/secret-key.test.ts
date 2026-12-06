import { existsSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadOrCreateSecretKeyFile, secretKeyPath } from './secret-key.js'

describe('loadOrCreateSecretKeyFile', () => {
  let dir: string
  let notices: string[]
  const warn = (message: string): void => {
    notices.push(message)
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'whorl-secret-key-'))
    notices = []
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('generates the key beside the database on the first run and reads it back after', () => {
    const db = join(dir, 'data', 'notes.db')
    const first = loadOrCreateSecretKeyFile(db, { databaseExisted: false, warn })
    expect(first.key).toHaveLength(32)
    expect(first.id).toMatch(/^[0-9a-f]{16}$/)
    expect(existsSync(`${db}.secret-key`)).toBe(true)
    expect(statSync(`${db}.secret-key`).mode & 0o777).toBe(0o600)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/never delete it/)

    const second = loadOrCreateSecretKeyFile(db, { databaseExisted: true, warn })
    expect(second.id).toBe(first.id)
    expect(Buffer.from(second.key).equals(Buffer.from(first.key))).toBe(true)
    expect(notices).toHaveLength(1)
  })

  it('finds the same file from any working directory, given the same database', () => {
    const db = join(dir, 'notes.db')
    expect(secretKeyPath(db)).toBe(`${db}.secret-key`)
    const before = process.cwd()
    try {
      process.chdir(tmpdir())
      expect(secretKeyPath(db)).toBe(`${db}.secret-key`)
    } finally {
      process.chdir(before)
    }
  })

  it('warns that old hashes cannot be checked when it makes a key for a database that already exists', () => {
    const db = join(dir, 'notes.db')
    loadOrCreateSecretKeyFile(db, { databaseExisted: true, warn })
    expect(notices[0]).toMatch(/can no longer be checked/)
  })

  it('keeps an in-memory database key in memory, with no file', async () => {
    const key = loadOrCreateSecretKeyFile(':memory:', { databaseExisted: false, warn })
    expect(key.key).toHaveLength(32)
    expect(existsSync(':memory:.secret-key')).toBe(false)
    expect(notices).toEqual([])
  })

  it('stops and says to move a key that sits where no database is', async () => {
    const db = join(dir, 'weather', 'data', 'agent.db')
    const strayDb = join(dir, 'elsewhere', 'data', 'agent.db')
    await mkdir(join(dir, 'elsewhere', 'data'), { recursive: true })
    await writeFile(`${strayDb}.secret-key`, Buffer.alloc(32, 1))
    expect(() =>
      loadOrCreateSecretKeyFile(db, { databaseExisted: true, strayKeyDbPath: strayDb, warn }),
    ).toThrow(/found a secret hash key at .*elsewhere.*Move the file to/)
    expect(existsSync(`${db}.secret-key`)).toBe(false)
  })

  it('leaves a key alone when it belongs to the database beside it', async () => {
    const db = join(dir, 'weather', 'data', 'agent.db')
    const otherDb = join(dir, 'elsewhere', 'data', 'agent.db')
    await mkdir(join(dir, 'elsewhere', 'data'), { recursive: true })
    await writeFile(otherDb, '')
    await writeFile(`${otherDb}.secret-key`, Buffer.alloc(32, 1))
    loadOrCreateSecretKeyFile(db, { databaseExisted: false, strayKeyDbPath: otherDb, warn })
    expect(existsSync(`${db}.secret-key`)).toBe(true)
  })
})
