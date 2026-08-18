import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadOrCreateSecretHashKey } from './secret-key.js'

describe('loadOrCreateSecretHashKey', () => {
  let dir: string
  let dbPath: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'whorl-agent-secret-key-'))
    dbPath = join(dir, 'agent.db')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('generates a 32-byte key on first use and warns once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const key = loadOrCreateSecretHashKey(dbPath)
    expect(key.key.length).toBe(32)
    expect(key.id.length).toBeGreaterThan(0)
    expect(key.id.includes(':')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('reuses the same key and id on a later call', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const first = loadOrCreateSecretHashKey(dbPath)
    vi.restoreAllMocks()

    const second = loadOrCreateSecretHashKey(dbPath)
    expect(Buffer.from(second.key).equals(Buffer.from(first.key))).toBe(true)
    expect(second.id).toBe(first.id)
  })

  it('does not warn once the key already exists', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    loadOrCreateSecretHashKey(dbPath)
    vi.restoreAllMocks()

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    loadOrCreateSecretHashKey(dbPath)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('creates the database directory if it does not exist yet', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const nested = join(dir, 'nested', 'agent.db')
    const key = loadOrCreateSecretHashKey(nested)
    expect(key.key.length).toBe(32)
    vi.restoreAllMocks()
  })
})
