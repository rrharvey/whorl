import { describe, expect, it } from 'vitest'
import {
  canonicalArguments,
  canonicalArgumentsHash,
  canonicalize,
  identityArguments,
} from './canonicalize.js'
import type { OfflineTool } from './declaration.js'

const search: OfflineTool = {
  name: 'search',
  description: 'Search the index',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  identityFields: ['query'],
  incidentalFields: ['pageSize'],
  allowPositionalMatch: false,
  effectful: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

describe('canonicalize', () => {
  it('sorts object keys', () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })

  it('sorts nested keys too', () => {
    expect(canonicalize({ outer: { z: 1, a: 2 } })).toBe('{"outer":{"a":2,"z":1}}')
  })

  it('keeps array order', () => {
    // Argument order is a choice the caller made. Key order is not.
    expect(canonicalize(['b', 'a'])).toBe('["b","a"]')
  })

  it('drops undefined values', () => {
    expect(canonicalize({ a: 1, b: undefined })).toBe('{"a":1}')
  })

  it('renders a bare undefined as null', () => {
    expect(canonicalize(undefined)).toBe('null')
  })
})

describe('canonicalArguments', () => {
  it('strips the declared incidental fields', () => {
    expect(canonicalArguments(search, { query: 'whorl', pageSize: 20 })).toBe('{"query":"whorl"}')
  })

  it('makes two calls differing only by an incidental field agree', () => {
    const wide = canonicalArguments(search, { query: 'whorl', pageSize: 100 })
    const narrow = canonicalArguments(search, { query: 'whorl', pageSize: 5 })
    expect(wide).toBe(narrow)
  })

  it('does not strip incidental names nested inside a value', () => {
    expect(canonicalArguments(search, { query: { pageSize: 3 } })).toBe('{"query":{"pageSize":3}}')
  })
})

describe('canonicalArgumentsHash', () => {
  it('is a plain sha256 content hash', () => {
    expect(canonicalArgumentsHash(search, { query: 'whorl' })).toMatch(/^sha256:[0-9a-f]{64}$/)
  })

  it('agrees when only key order differs', () => {
    const one = canonicalArgumentsHash(search, { query: 'whorl', locale: 'en' })
    const other = canonicalArgumentsHash(search, { locale: 'en', query: 'whorl' })
    expect(one).toBe(other)
  })

  it('disagrees when an identity field differs', () => {
    const one = canonicalArgumentsHash(search, { query: 'whorl' })
    const other = canonicalArgumentsHash(search, { query: 'something else' })
    expect(one).not.toBe(other)
  })
})

describe('identityArguments', () => {
  it('keeps only the declared identity fields', () => {
    expect(identityArguments(search, { query: 'whorl', locale: 'en' })).toBe('{"query":"whorl"}')
  })

  it('lets two calls that both omit the field agree', () => {
    expect(identityArguments(search, {})).toBe(identityArguments(search, { locale: 'en' }))
  })
})
