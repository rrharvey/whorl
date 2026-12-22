import { describe, expect, it } from 'vitest'
import { parseToolDeclaration, parseToolEvalSpec } from './parse.js'
import type { EffectfulTool, ReadOnlyTool, ToolDeclaration } from './declaration.js'
import type {
  EffectfulEvalSpec,
  OfflineEvalSpec,
  ReplayableEvalSpec,
  ToolEvalSpec,
} from './eval.js'
import type { EffectfulToolHandler, ReadOnlyToolHandler, ToolHandler } from './execute.js'

function readOnly(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'read_file',
    description: 'Read a file from disk',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: false,
    ...overrides,
  }
}

function effectful(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'send_email',
    description: 'Send an email',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: true,
    honorsIdempotencyKey: true,
    ...overrides,
  }
}

function spec(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    identityFields: ['path'],
    incidentalFields: [],
    allowPositionalMatch: false,
    safeToReplayLive: false,
    defaultMissPolicy: 'fail',
    ...overrides,
  }
}

function issuesOf(value: unknown): readonly string[] {
  const result = parseToolDeclaration(value)
  return result.ok ? [] : result.issues
}

function specIssuesOf(value: unknown, effectfulTool: boolean): readonly string[] {
  const result = parseToolEvalSpec(value, { effectful: effectfulTool })
  return result.ok ? [] : result.issues
}

describe('parseToolDeclaration', () => {
  it('accepts both shapes', () => {
    expect(parseToolDeclaration(readOnly()).ok).toBe(true)
    expect(parseToolDeclaration(effectful()).ok).toBe(true)
  })

  it('rejects a non-object', () => {
    expect(issuesOf('read_file')).toEqual(['declaration must be an object'])
  })

  it('reports every problem, not just the first', () => {
    const issues = issuesOf(readOnly({ name: '', effectful: 'no' }))
    expect(issues.length).toBeGreaterThan(1)
  })

  it('requires a non-empty name', () => {
    expect(issuesOf(readOnly({ name: '' }))).toContain('name must be a non-empty string')
  })

  it('requires the three fields that go out in the request', () => {
    expect(issuesOf(readOnly({ description: '' }))).toContain(
      'description must be a non-empty string',
    )
    expect(issuesOf(readOnly({ schemaVersion: undefined }))).toContain(
      'schemaVersion must be a non-empty string',
    )
    expect(issuesOf(readOnly({ inputSchema: 'a string' }))).toContain(
      'inputSchema must be an object',
    )
  })

  it('does not try to check the schema itself', () => {
    // A JSON Schema is the provider's to validate and then the tool's. Checking
    // it here would mean tracking a spec we do not own.
    expect(parseToolDeclaration(readOnly({ inputSchema: { nonsense: true } })).ok).toBe(true)
  })

  it('rejects an unknown field, because a typo here is silent otherwise', () => {
    expect(issuesOf(readOnly({ efectful: false }))).toContain('unknown field: efectful')
  })

  it('accepts a strict tool whose objects are all closed', () => {
    const schema = {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
      additionalProperties: false,
    }
    expect(parseToolDeclaration(readOnly({ strict: true, inputSchema: schema })).ok).toBe(true)
  })

  it('refuses a strict tool with an open object, because the provider would refuse it', () => {
    expect(issuesOf(readOnly({ strict: true, inputSchema: { type: 'object' } }))).toStrictEqual([
      'inputSchema is an object without additionalProperties: false',
    ])
  })

  it('leaves the schema alone on a tool that is not strict', () => {
    expect(parseToolDeclaration(readOnly({ strict: false })).ok).toBe(true)
  })

  it('rejects a strict that is not a boolean', () => {
    expect(issuesOf(readOnly({ strict: 'yes' }))).toContain('strict must be a boolean when present')
  })

  it('accepts concurrent on a read-only tool', () => {
    expect(parseToolDeclaration(readOnly({ concurrent: true })).ok).toBe(true)
  })

  it('refuses concurrent on an effectful or a client-side tool, which always runs alone', () => {
    expect(issuesOf(effectful({ concurrent: true }))).toContain(
      'concurrent must be absent on an effectful tool',
    )
    expect(issuesOf(readOnly({ concurrent: true, clientSide: true }))).toContain(
      'concurrent must be absent on a client-side tool',
    )
    expect(issuesOf(readOnly({ concurrent: 1 }))).toContain(
      'concurrent must be a boolean when present',
    )
  })

  it('rejects the eval fields, which now belong to the eval spec', () => {
    expect(issuesOf(readOnly({ identityFields: ['path'] }))).toContain(
      'unknown field: identityFields',
    )
    expect(issuesOf(readOnly({ defaultMissPolicy: 'fail' }))).toContain(
      'unknown field: defaultMissPolicy',
    )
  })

  it('requires honorsIdempotencyKey on an effectful tool', () => {
    const { honorsIdempotencyKey: _dropped, ...withoutKey } = effectful()
    expect(issuesOf(withoutKey)).toContain(
      'honorsIdempotencyKey must be a boolean on an effectful tool',
    )
  })

  it('refuses honorsIdempotencyKey on a read-only tool', () => {
    // Nothing to reconcile, so there is no question for the host to answer.
    expect(issuesOf(readOnly({ honorsIdempotencyKey: true }))).toContain(
      'honorsIdempotencyKey must be absent on a read-only tool',
    )
  })

  it('accepts the reserved suspension timeout', () => {
    expect(parseToolDeclaration(readOnly({ suspensionTimeoutMs: 30_000 })).ok).toBe(true)
  })

  it('rejects a suspension timeout that is not a positive integer', () => {
    expect(issuesOf(readOnly({ suspensionTimeoutMs: 0 }))).toContain(
      'suspensionTimeoutMs must be an integer >= 1 when present',
    )
  })

  it('accepts a count of newest results to keep', () => {
    expect(parseToolDeclaration(readOnly({ keepNewestResults: 4 })).ok).toBe(true)
  })

  it('rejects a keep count that is not a positive integer', () => {
    for (const keep of [0, 1.5, '2']) {
      expect(issuesOf(readOnly({ keepNewestResults: keep }))).toContain(
        'keepNewestResults must be an integer >= 1 when present',
      )
    }
  })

  it('accepts clientSide, which the declaration has always had', () => {
    expect(parseToolDeclaration(readOnly({ clientSide: true })).ok).toBe(true)
  })

  it('accepts showArguments either way, and refuses anything but a boolean', () => {
    expect(parseToolDeclaration(readOnly({ showArguments: true })).ok).toBe(true)
    expect(parseToolDeclaration(readOnly({ showArguments: false })).ok).toBe(true)
    expect(issuesOf(readOnly({ showArguments: 'yes' }))).toContain(
      'showArguments must be a boolean when present',
    )
  })

  it('rejects a clientSide that is not a boolean', () => {
    expect(issuesOf(readOnly({ clientSide: 'yes' }))).toContain(
      'clientSide must be a boolean when present',
    )
  })
})

describe('parseToolEvalSpec', () => {
  it('accepts each of the three shapes', () => {
    expect(parseToolEvalSpec(spec(), { effectful: false }).ok).toBe(true)
    expect(parseToolEvalSpec(spec({ safeToReplayLive: true }), { effectful: false }).ok).toBe(true)
    const forEffectful = spec({ identityFields: ['to'], safeToReplayLive: undefined })
    expect(parseToolEvalSpec(forEffectful, { effectful: true }).ok).toBe(true)
  })

  it('rejects a non-object', () => {
    expect(specIssuesOf('exact', false)).toEqual(['eval spec must be an object'])
  })

  it('requires the field lists and the positional opt-in', () => {
    expect(specIssuesOf(spec({ identityFields: 'path' }), false)).toContain(
      'identityFields must be an array of non-empty strings',
    )
    expect(specIssuesOf(spec({ allowPositionalMatch: undefined }), false)).toContain(
      'allowPositionalMatch must be a boolean',
    )
  })

  it('rejects a repeated field name', () => {
    expect(specIssuesOf(spec({ identityFields: ['path', 'path'] }), false)).toContain(
      'identityFields must not repeat a name',
    )
  })

  it('rejects an unknown field, because a typo here is silent otherwise', () => {
    expect(specIssuesOf(spec({ simluateHint: 'oops' }), false)).toContain(
      'unknown field: simluateHint',
    )
  })

  it('rejects a miss policy nobody defined', () => {
    expect(specIssuesOf(spec({ defaultMissPolicy: 'vibes' }), false)).toContain(
      'defaultMissPolicy must be one of: fail, stub, simulate, live',
    )
  })

  it('rejects a declaration field, which stays on the declaration', () => {
    expect(specIssuesOf(spec({ schemaVersion: '1' }), false)).toContain(
      'unknown field: schemaVersion',
    )
  })
})

describe('the stub coupling', () => {
  const stubbing = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    spec({ defaultMissPolicy: 'stub', stubResult: { content: 'nothing found' }, ...overrides })

  it('accepts a stub that declares its result', () => {
    const parsed = parseToolEvalSpec(stubbing(), { effectful: false })
    expect(parsed.ok).toBe(true)
  })

  it('accepts a stub on a tool that could have gone live instead', () => {
    const parsed = parseToolEvalSpec(stubbing({ safeToReplayLive: true }), { effectful: false })
    expect(parsed.ok).toBe(true)
  })

  it('accepts a stub whose honest answer is a refusal', () => {
    const parsed = parseToolEvalSpec(
      stubbing({ stubResult: { content: 'no such file', isError: true } }),
      { effectful: false },
    )
    expect(parsed.ok).toBe(true)
  })

  it('accepts an empty result, which is a real thing for a tool to answer', () => {
    expect(
      parseToolEvalSpec(stubbing({ stubResult: { content: '' } }), { effectful: false }).ok,
    ).toBe(true)
  })

  it('refuses a stub with no result, because the miss has nothing to answer with', () => {
    expect(specIssuesOf(stubbing({ stubResult: undefined }), false)).toContain(
      'stubResult must be an object when defaultMissPolicy is stub',
    )
  })

  it('refuses a result that is not a result', () => {
    expect(specIssuesOf(stubbing({ stubResult: 'nothing found' }), false)).toContain(
      'stubResult must be an object when defaultMissPolicy is stub',
    )
    expect(specIssuesOf(stubbing({ stubResult: { content: 42 } }), false)).toContain(
      'stubResult.content must be a string',
    )
    expect(
      specIssuesOf(stubbing({ stubResult: { content: 'ok', isError: 'yes' } }), false),
    ).toContain('stubResult.isError must be a boolean when present')
  })

  it('refuses a typo inside the result, and says which object it was in', () => {
    expect(
      specIssuesOf(stubbing({ stubResult: { content: 'ok', isEror: true } }), false),
    ).toContain('unknown field: stubResult.isEror')
  })

  it('refuses a result under a policy that would never read it', () => {
    expect(specIssuesOf(spec({ stubResult: { content: 'ok' } }), false)).toContain(
      'stubResult must be absent unless defaultMissPolicy is stub',
    )
  })

  it('refuses a result on an effectful tool, which may not stub at all', () => {
    const { safeToReplayLive: _dropped, ...forEffectful } = spec({
      stubResult: { content: 'sent' },
    })
    expect(specIssuesOf(forEffectful, true)).toContain(
      'stubResult must be absent on an effectful tool',
    )
  })

  it('says the effectful thing once, not twice', () => {
    const { safeToReplayLive: _dropped, ...forEffectful } = spec({
      defaultMissPolicy: 'stub',
      stubResult: { content: 'sent' },
    })
    const issues = specIssuesOf(forEffectful, true)
    expect(issues).toContain('stubResult must be absent on an effectful tool')
    expect(issues).not.toContain('stubResult must be absent unless defaultMissPolicy is stub')
  })
})

describe('the effectful coupling', () => {
  const forEffectful = (overrides: Record<string, unknown> = {}): Record<string, unknown> => {
    const { safeToReplayLive: _dropped, ...rest } = spec(overrides)
    return rest
  }

  it('refuses a live miss policy', () => {
    expect(specIssuesOf(forEffectful({ defaultMissPolicy: 'live' }), true)).toContain(
      'defaultMissPolicy on an effectful tool must be one of: fail, simulate',
    )
  })

  it('refuses a stub miss policy, because a faked effect is worse than a failure', () => {
    expect(specIssuesOf(forEffectful({ defaultMissPolicy: 'stub' }), true)).toContain(
      'defaultMissPolicy on an effectful tool must be one of: fail, simulate',
    )
  })

  it('allows simulate', () => {
    const parsed = parseToolEvalSpec(forEffectful({ defaultMissPolicy: 'simulate' }), {
      effectful: true,
    })
    expect(parsed.ok).toBe(true)
  })

  it('refuses safeToReplayLive', () => {
    expect(specIssuesOf(spec({ safeToReplayLive: true }), true)).toContain(
      'safeToReplayLive must be absent on an effectful tool',
    )
  })
})

describe('the live coupling', () => {
  it('refuses live without safeToReplayLive', () => {
    expect(specIssuesOf(spec({ defaultMissPolicy: 'live' }), false)).toContain(
      'defaultMissPolicy may only be live on a tool declaring safeToReplayLive',
    )
  })

  it('allows live when the tool claims safeToReplayLive', () => {
    const parsed = parseToolEvalSpec(spec({ safeToReplayLive: true, defaultMissPolicy: 'live' }), {
      effectful: false,
    })
    expect(parsed.ok).toBe(true)
  })
})

describe('declaration and spec types', () => {
  it('keeps the couplings compile errors, not review comments', () => {
    const send: EffectfulEvalSpec = {
      identityFields: ['to'],
      incidentalFields: [],
      allowPositionalMatch: false,
      // @ts-expect-error an effectful tool may only fail or simulate
      defaultMissPolicy: 'live',
    }

    const index: ReplayableEvalSpec = {
      identityFields: ['query'],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: true,
      defaultMissPolicy: 'live',
    }

    const read: OfflineEvalSpec = {
      identityFields: ['path'],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      // @ts-expect-error live needs safeToReplayLive
      defaultMissPolicy: 'live',
    }

    const all: ToolEvalSpec[] = [send, index, read]
    expect(all).toHaveLength(3)
  })

  it('refuses safeToReplayLive on an effectful spec at compile time', () => {
    const send: EffectfulEvalSpec = {
      identityFields: ['to'],
      incidentalFields: [],
      allowPositionalMatch: false,
      // @ts-expect-error meaningless on a tool that changes the world
      safeToReplayLive: true,
      defaultMissPolicy: 'fail',
    }
    expect(send.defaultMissPolicy).toBe('fail')
  })

  it('refuses honorsIdempotencyKey on a read-only declaration at compile time', () => {
    const read: ReadOnlyTool = {
      name: 'read_file',
      description: 'Read a file from disk',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: false,
      // @ts-expect-error nothing for resume to reconcile, so there is no answer to give
      honorsIdempotencyKey: true,
    }
    const all: ToolDeclaration[] = [read]
    expect(all).toHaveLength(1)
  })

  it('refuses a read-only spec on an effectful handler at compile time', () => {
    const declaration: EffectfulTool = {
      name: 'send_email',
      description: 'Send an email',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: true,
      honorsIdempotencyKey: true,
    }

    const mail: EffectfulToolHandler = {
      declaration,
      evalSpec: {
        identityFields: ['to'],
        incidentalFields: [],
        allowPositionalMatch: false,
        // @ts-expect-error an effectful tool may only carry an effectful spec
        safeToReplayLive: false,
        defaultMissPolicy: 'fail',
      },
      run: () => ({ content: 'sent' }),
    }

    // Opting out is the ordinary case, and it needs no spec at all.
    const read: ReadOnlyToolHandler = {
      declaration: {
        name: 'read_file',
        description: 'Read a file from disk',
        inputSchema: { type: 'object' },
        schemaVersion: '1',
        effectful: false,
      },
      run: () => ({ content: 'ok' }),
    }

    const handlers: ToolHandler[] = [mail, read]
    expect(handlers).toHaveLength(2)
  })
})
