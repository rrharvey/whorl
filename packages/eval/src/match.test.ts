/**
 * The matcher, against fixtures built by hand. No driver and no events — this
 * is about which recorded call answers which live one, and about a fixture
 * that has answered not answering again.
 */

import { runId, toolCallId } from '@rrharvey/whorl-events'
import type { ToolEvalSpec } from '@rrharvey/whorl-tools'
import { describe, expect, it } from 'vitest'
import type { Fixture } from './fixtures.js'
import { createFixturePool } from './match.js'

const RUN_ID = runId('run_1')

let nextId = 0

function fixture(name: string, args: Record<string, unknown>, content = 'ok'): Fixture {
  nextId += 1
  return {
    sourceRunId: RUN_ID,
    sourceToolCallId: toolCallId(`call_${nextId}`),
    name,
    arguments: args,
    outcome: {
      kind: 'result',
      result: {
        kind: 'inline',
        mediaType: 'text/plain',
        bytes: content.length,
        hash: 'sha256:x',
        tags: ['tool-io'],
        data: content,
      },
      isError: false,
    },
  }
}

/** The three fields these tests vary. Everything else is the strict default. */
interface MatchRules {
  readonly identityFields?: readonly string[]
  readonly incidentalFields?: readonly string[]
  readonly allowPositionalMatch?: boolean
}

function spec(rules: MatchRules = {}): ToolEvalSpec {
  return {
    identityFields: rules.identityFields ?? [],
    incidentalFields: rules.incidentalFields ?? [],
    allowPositionalMatch: rules.allowPositionalMatch ?? false,
    safeToReplayLive: false,
    defaultMissPolicy: 'fail',
  }
}

describe('the fixture pool', () => {
  it('matches at exact when every argument agrees', () => {
    const recorded = fixture('search', { query: 'whorl', limit: 10 })
    const pool = createFixturePool([recorded])

    const match = pool.take('search', { limit: 10, query: 'whorl' }, spec())

    expect(match?.tier).toBe('exact')
    expect(match?.fixture).toBe(recorded)
  })

  it('does not match a different tool with the same arguments', () => {
    const pool = createFixturePool([fixture('search', { query: 'whorl' })])

    expect(pool.take('lookup', { query: 'whorl' }, spec())).toBeUndefined()
  })

  it('matches at exact once an incidental field is stripped', () => {
    const recorded = fixture('search', { query: 'whorl', requestId: 'req_1' })
    const pool = createFixturePool([recorded])
    const withIncidental = spec({ incidentalFields: ['requestId'] })

    // The same call, with a different request id, is the same call.
    expect(pool.take('search', { query: 'whorl', requestId: 'req_2' }, withIncidental)?.tier).toBe(
      'exact',
    )
  })

  it('misses when the differing field was not declared incidental', () => {
    const pool = createFixturePool([fixture('search', { query: 'whorl', requestId: 'req_1' })])

    expect(pool.take('search', { query: 'whorl', requestId: 'req_2' }, spec())).toBeUndefined()
  })

  it('matches at identity when the other arguments differ', () => {
    const recorded = fixture('readFile', { path: '/etc/hosts', encoding: 'utf8' })
    const pool = createFixturePool([recorded])
    const withIdentity = spec({ identityFields: ['path'] })

    const match = pool.take('readFile', { path: '/etc/hosts', encoding: 'latin1' }, withIdentity)

    expect(match?.tier).toBe('identity')
    expect(match?.fixture).toBe(recorded)
  })

  it('declines identity when the tool named no identity fields', () => {
    const pool = createFixturePool([fixture('readFile', { path: '/etc/hosts', encoding: 'utf8' })])

    // Two empty identities are equal, so a tool with no identity fields would
    // otherwise have every call answered by its first recording.
    expect(pool.take('readFile', { path: '/other', encoding: 'utf8' }, spec())).toBeUndefined()
  })

  it('declines identity when this call supplied none of the named fields', () => {
    const pool = createFixturePool([fixture('readFile', { path: '/etc/passwd' }, 'secret')])
    // The spec misspells the argument, so neither side has an identity to
    // compare. Matching anyway would hand this call the passwd recording.
    const misspelled = spec({ identityFields: ['filePath'] })

    expect(pool.take('readFile', { path: '/unrelated' }, misspelled)).toBeUndefined()
  })

  it('declines identity when an optional identity field is on neither side', () => {
    const pool = createFixturePool([fixture('page', { report: 'sales' })])
    const withCursor = spec({ identityFields: ['cursor'] })

    // Same tool, different report, and neither call paged. The cursor says
    // nothing about either one, so it may not be what matches them.
    expect(pool.take('page', { report: 'headcount' }, withCursor)).toBeUndefined()
  })

  it('still matches at identity when both calls supplied some of the fields', () => {
    const recorded = fixture('search', { query: 'whorl', org: 'acme' })
    const pool = createFixturePool([recorded])
    const withIdentity = spec({ identityFields: ['query', 'org'] })

    // `org` is on neither call, `query` is on both. One supplied field is
    // enough to compare.
    expect(pool.take('search', { query: 'whorl', page: 2 }, withIdentity)).toBeUndefined()
    expect(pool.take('search', { query: 'whorl', org: 'acme', page: 2 }, withIdentity)?.tier).toBe(
      'identity',
    )
  })

  it('prefers exact over identity', () => {
    const looser = fixture('readFile', { path: '/etc/hosts', encoding: 'latin1' }, 'loose')
    const exact = fixture('readFile', { path: '/etc/hosts', encoding: 'utf8' }, 'exact')
    const pool = createFixturePool([looser, exact])
    const withIdentity = spec({ identityFields: ['path'] })

    const match = pool.take('readFile', { path: '/etc/hosts', encoding: 'utf8' }, withIdentity)

    expect(match?.tier).toBe('exact')
    expect(match?.fixture).toBe(exact)
  })

  it('spends a fixture, so a second identical call goes to the next one', () => {
    const first = fixture('clock', {}, 'noon')
    const second = fixture('clock', {}, 'one')
    const pool = createFixturePool([first, second])

    expect(pool.take('clock', {}, spec())?.fixture).toBe(first)
    expect(pool.take('clock', {}, spec())?.fixture).toBe(second)
    expect(pool.take('clock', {}, spec())).toBeUndefined()
    expect(pool.remaining).toBe(0)
  })

  it('counts what has not been taken', () => {
    const pool = createFixturePool([fixture('clock', {}), fixture('search', { query: 'a' })])

    expect(pool.remaining).toBe(2)
    pool.take('clock', {}, spec())
    expect(pool.remaining).toBe(1)

    // A call that matched nothing takes nothing, so the count holds.
    pool.take('search', { query: 'b' }, spec())
    expect(pool.remaining).toBe(1)
  })

  it('misses rather than matching positionally, even for a tool that allows it', () => {
    // The one recording is for a different query, so only positional could
    // answer — and positional is not built. A tool that opted into it gets the
    // honest miss rather than a tier it did not get.
    const pool = createFixturePool([fixture('search', { query: 'whorl' })])
    const positional = spec({ allowPositionalMatch: true })

    expect(pool.take('search', { query: 'something else' }, positional)).toBeUndefined()
  })

  it('matches whatever the argument order was', () => {
    const pool = createFixturePool([fixture('search', { b: 2, a: 1 })])

    expect(pool.take('search', { a: 1, b: 2 }, spec())?.tier).toBe('exact')
  })
})
