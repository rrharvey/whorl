import { DEFAULT_DATABASE_PATH } from '@rrharvey/whorl/sqlite/advanced'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveDatabasePath } from './db.js'

describe('resolveDatabasePath', () => {
  const original = process.env['WHORL_DB']

  beforeEach(() => {
    delete process.env['WHORL_DB']
  })

  afterEach(() => {
    if (original === undefined) delete process.env['WHORL_DB']
    else process.env['WHORL_DB'] = original
  })

  it('falls back to the reference driver default', () => {
    expect(resolveDatabasePath()).toBe(DEFAULT_DATABASE_PATH)
  })

  it('WHORL_DB wins over the default', () => {
    process.env['WHORL_DB'] = 'data/env.db'
    expect(resolveDatabasePath()).toBe('data/env.db')
  })

  it('an explicit path wins over WHORL_DB', () => {
    process.env['WHORL_DB'] = 'data/env.db'
    expect(resolveDatabasePath({ path: 'data/explicit.db' })).toBe('data/explicit.db')
  })
})
