import { describe, expect, it } from 'vitest'
import { allowsTier, parseToolDeclaration } from './parse.js'
import type { EffectfulTool, OfflineTool, ReplayableTool, ToolDeclaration } from './declaration.js'

function offline(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'read_file',
    description: 'Read a file from disk',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    identityFields: ['path'],
    incidentalFields: [],
    allowPositionalMatch: false,
    effectful: false,
    safeToReplayLive: false,
    defaultMissPolicy: 'fail',
    ...overrides,
  }
}

function effectful(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'send_email',
    description: 'Send an email',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    identityFields: ['to', 'subject'],
    incidentalFields: ['requestId'],
    allowPositionalMatch: false,
    effectful: true,
    honorsIdempotencyKey: true,
    defaultMissPolicy: 'fail',
    ...overrides,
  }
}

function issuesOf(value: unknown): readonly string[] {
  const result = parseToolDeclaration(value)
  return result.ok ? [] : result.issues
}

describe('parseToolDeclaration', () => {
  it('accepts each of the three shapes', () => {
    expect(parseToolDeclaration(offline()).ok).toBe(true)
    expect(parseToolDeclaration(effectful()).ok).toBe(true)
    expect(parseToolDeclaration(offline({ safeToReplayLive: true })).ok).toBe(true)
  })

  it('rejects a non-object', () => {
    expect(issuesOf('read_file')).toEqual(['declaration must be an object'])
  })

  it('reports every problem, not just the first', () => {
    const issues = issuesOf(offline({ name: '', identityFields: 'path' }))
    expect(issues.length).toBeGreaterThan(1)
  })

  it('requires a non-empty name', () => {
    expect(issuesOf(offline({ name: '' }))).toContain('name must be a non-empty string')
  })

  it('requires the three fields that go out in the request', () => {
    expect(issuesOf(offline({ description: '' }))).toContain(
      'description must be a non-empty string',
    )
    expect(issuesOf(offline({ schemaVersion: undefined }))).toContain(
      'schemaVersion must be a non-empty string',
    )
    expect(issuesOf(offline({ inputSchema: 'a string' }))).toContain(
      'inputSchema must be an object',
    )
  })

  it('does not try to check the schema itself', () => {
    // A JSON Schema is the provider's to validate and then the tool's. Checking
    // it here would mean tracking a spec we do not own.
    expect(parseToolDeclaration(offline({ inputSchema: { nonsense: true } })).ok).toBe(true)
  })

  it('rejects a repeated field name', () => {
    expect(issuesOf(offline({ identityFields: ['path', 'path'] }))).toContain(
      'identityFields must not repeat a name',
    )
  })

  it('rejects an unknown field, because a typo here is silent otherwise', () => {
    expect(issuesOf(offline({ simluateHint: 'oops' }))).toContain('unknown field: simluateHint')
  })

  it('accepts the reserved suspension timeout', () => {
    expect(parseToolDeclaration(offline({ suspensionTimeoutMs: 30_000 })).ok).toBe(true)
  })

  it('rejects a suspension timeout that is not a positive integer', () => {
    expect(issuesOf(offline({ suspensionTimeoutMs: 0 }))).toContain(
      'suspensionTimeoutMs must be an integer >= 1 when present',
    )
  })
})

describe('the effectful coupling', () => {
  it('refuses a live miss policy', () => {
    expect(issuesOf(effectful({ defaultMissPolicy: 'live' }))).toContain(
      'defaultMissPolicy on an effectful tool must be one of: fail, simulate',
    )
  })

  it('refuses a stub miss policy, because a faked effect is worse than a failure', () => {
    expect(issuesOf(effectful({ defaultMissPolicy: 'stub' }))).toContain(
      'defaultMissPolicy on an effectful tool must be one of: fail, simulate',
    )
  })

  it('allows simulate', () => {
    expect(parseToolDeclaration(effectful({ defaultMissPolicy: 'simulate' })).ok).toBe(true)
  })

  it('requires honorsIdempotencyKey', () => {
    const { honorsIdempotencyKey: _dropped, ...withoutKey } = effectful()
    expect(issuesOf(withoutKey)).toContain(
      'honorsIdempotencyKey must be a boolean on an effectful tool',
    )
  })

  it('refuses safeToReplayLive', () => {
    expect(issuesOf(effectful({ safeToReplayLive: true }))).toContain(
      'safeToReplayLive must be absent on an effectful tool',
    )
  })
})

describe('the live coupling', () => {
  it('refuses live without safeToReplayLive', () => {
    expect(issuesOf(offline({ defaultMissPolicy: 'live' }))).toContain(
      'defaultMissPolicy may only be live on a tool declaring safeToReplayLive',
    )
  })

  it('allows live when the tool claims safeToReplayLive', () => {
    expect(
      parseToolDeclaration(offline({ safeToReplayLive: true, defaultMissPolicy: 'live' })).ok,
    ).toBe(true)
  })
})

describe('allowsTier', () => {
  const declaration = parseToolDeclaration(offline())
  const value = declaration.ok ? declaration.value : undefined

  it('refuses positional unless the tool opted in', () => {
    expect(value && allowsTier(value, 'positional')).toBe(false)
  })

  it('allows positional once the tool opts in', () => {
    const opted = parseToolDeclaration(offline({ allowPositionalMatch: true }))
    expect(opted.ok && allowsTier(opted.value, 'positional')).toBe(true)
  })

  it('allows the stronger tiers regardless', () => {
    expect(value && allowsTier(value, 'exact')).toBe(true)
    expect(value && allowsTier(value, 'identity')).toBe(true)
  })

  it('refuses a tier it has never heard of', () => {
    expect(value && allowsTier(value, 'vibes')).toBe(false)
  })
})

describe('declaration types', () => {
  it('makes the couplings compile errors, not review comments', () => {
    const send: EffectfulTool = {
      name: 'send_email',
      description: 'Send an email',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      identityFields: ['to'],
      incidentalFields: [],
      allowPositionalMatch: false,
      effectful: true,
      honorsIdempotencyKey: true,
      // @ts-expect-error an effectful tool may only fail or simulate
      defaultMissPolicy: 'live',
    }

    const index: ReplayableTool = {
      name: 'search',
      description: 'Search the index',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      identityFields: ['query'],
      incidentalFields: [],
      allowPositionalMatch: false,
      effectful: false,
      safeToReplayLive: true,
      defaultMissPolicy: 'live',
    }

    const read: OfflineTool = {
      name: 'read_file',
      description: 'Read a file from disk',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      identityFields: ['path'],
      incidentalFields: [],
      allowPositionalMatch: false,
      effectful: false,
      safeToReplayLive: false,
      // @ts-expect-error live needs safeToReplayLive
      defaultMissPolicy: 'live',
    }

    const all: ToolDeclaration[] = [send, index, read]
    expect(all).toHaveLength(3)
  })

  it('refuses safeToReplayLive on an effectful tool at compile time', () => {
    const send: EffectfulTool = {
      name: 'send_email',
      description: 'Send an email',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      identityFields: ['to'],
      incidentalFields: [],
      allowPositionalMatch: false,
      effectful: true,
      honorsIdempotencyKey: false,
      // @ts-expect-error meaningless on a tool that changes the world
      safeToReplayLive: true,
      defaultMissPolicy: 'fail',
    }
    expect(send.name).toBe('send_email')
  })
})
