import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkAbortBefore,
  checkAbortMidStream,
  checkAbortWhileWaiting,
  checkBadRequest,
  checkBrokenStream,
  checkDeltasNotAwaited,
  checkFixtureCoverage,
  checkProviderIds,
  checkProviderOptions,
  checkRecordedBytes,
  checkRendererIsPure,
  checkResponse,
  checkRetryAfter,
  checkServerErrorRetried,
  checkUsageShape,
  DEFAULT_ERROR_BODIES,
  ProviderConformanceError,
} from './checks.js'
import {
  readProviderFixtures,
  recordProviderFixture,
  writeProviderFixture,
  type ProviderFactory,
  type ProviderFixture,
} from './fixture.js'
import { runProviderConformance } from './suite.js'
import { toyFixtures, toyProvider, type Flaws } from './toy-provider.test-support.js'

const fixtures = toyFixtures()
const byName = (name: string): ProviderFixture => {
  const found = fixtures.find((fixture) => fixture.name === name)
  if (found === undefined) throw new Error(`no toy fixture named ${name}`)
  return found
}
const textFixture = byName('text')
const toolFixture = byName('tool-call')
const flawed =
  (flaws: Flaws): ProviderFactory =>
  (harness) =>
    toyProvider(harness, flaws)
const errors = DEFAULT_ERROR_BODIES

// A provider with no flaws passes every case.
runProviderConformance('toy', (harness) => toyProvider(harness), { fixtures })

it('lets a renderer refuse options it does not take', () => {
  expect(() => {
    checkProviderOptions(flawed({ refusesOptions: true }), textFixture)
  }).not.toThrow()
})

describe('each check catches the fault it exists for', () => {
  const cases: readonly {
    readonly flaw: Flaws
    readonly check: (factory: ProviderFactory) => unknown
    readonly message: RegExp
  }[] = [
    {
      flaw: { dropsOptions: true },
      check: (f) => {
        checkProviderOptions(f, textFixture)
      },
      message: /left out an option under providerOptions.toy/,
    },
    {
      flaw: { sendsAllOptions: true },
      check: (f) => {
        checkProviderOptions(f, textFixture)
      },
      message: /options for another provider changed the request/,
    },
    {
      flaw: { otherAdapterId: true },
      check: (f) => checkProviderIds(f),
      message: /providerId "toy" and the adapter says "toy-2"/,
    },
    {
      flaw: { wrongRequestVersion: true },
      check: (f) => checkRecordedBytes(f, textFixture),
      message: /rendererVersion "toy\/v1@0"/,
    },
    {
      flaw: { clockInRequest: true },
      check: (f) => checkRendererIsPure(f, textFixture),
      message: /different bytes/,
    },
    {
      flaw: { readsEnvironment: true },
      check: (f) => checkRendererIsPure(f, textFixture),
      message: /read the environment/,
    },
    {
      flaw: { rewritesBody: true },
      check: (f) => checkResponse(f, textFixture),
      message: /sent "temperature"/,
    },
    {
      flaw: { overlappingUsage: true },
      check: (f) => checkResponse(f, textFixture),
      message: /usage is .*"inputTokens":40/,
    },
    {
      flaw: { dropsLastDelta: true },
      check: (f) => checkResponse(f, textFixture),
      message: /output deltas join to/,
    },
    {
      flaw: { miscountsDeltas: true },
      check: (f) => checkResponse(f, toolFixture),
      message: /deltaCount says 3/,
    },
    {
      flaw: { losesPartial: true },
      check: (f) => checkBrokenStream(f, textFixture, 0.5),
      message: /not a ModelStreamError/,
    },
    {
      flaw: { retriesAfterOutput: true },
      check: (f) => checkBrokenStream(f, textFixture, 0.5),
      message: /sent the request again after output/,
    },
    {
      flaw: { awaitsDeltas: true },
      check: (f) => checkDeltasNotAwaited(f, textFixture),
      message: /waited on onDelta/,
    },
    {
      flaw: { ignoresRetryAfter: true },
      check: (f) => checkRetryAfter(f, textFixture, errors),
      message: /2000 ms/,
    },
    {
      flaw: { reportsRetryLate: true },
      check: (f) => checkRetryAfter(f, textFixture, errors),
      message: /waited before it reported the retry/,
    },
    {
      flaw: { retriesBadRequest: true },
      check: (f) => checkBadRequest(f, textFixture, errors),
      message: /400 is marked retriable/,
    },
  ]

  it.each(cases.map((c) => [Object.keys(c.flaw)[0], c] as const))(
    '%s',
    async (_, { flaw, check, message }) => {
      // The same check passes on the provider without the flaw, so the failure
      // below is the flaw's and nothing else's.
      await check(flawed({}))
      const failed = await Promise.resolve()
        .then(() => check(flawed(flaw)))
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(failed).toBeInstanceOf(ProviderConformanceError)
      expect(failed).toHaveProperty('message', expect.stringMatching(message))
    },
  )
})

describe('the checks without a flaw', () => {
  it('pass on every cut point and every abort', async () => {
    for (const fixture of fixtures) {
      for (const fraction of [0.01, 0.25, 0.5, 0.75, 0.99]) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one case after another
        await expect(checkBrokenStream(flawed({}), fixture, fraction)).resolves.toBeUndefined()
      }
    }
    await expect(checkAbortBefore(flawed({}), textFixture)).resolves.toBeUndefined()
    await expect(checkAbortMidStream(flawed({}), textFixture)).resolves.toBeUndefined()
    await expect(checkAbortWhileWaiting(flawed({}), textFixture, errors)).resolves.toBeUndefined()
    await expect(checkServerErrorRetried(flawed({}), textFixture, errors)).resolves.toBeUndefined()
  })
})

describe('fixture coverage', () => {
  it('needs an answer that streams text', () => {
    expect(() => checkFixtureCoverage([toolFixture])).toThrow(/streams text/)
  })
  it('needs an answer that calls a tool', () => {
    expect(() => checkFixtureCoverage([textFixture])).toThrow(/calls a tool/)
  })
  it('needs unique names', () => {
    expect(() => checkFixtureCoverage([textFixture, toolFixture, textFixture])).toThrow(
      /share a name/,
    )
  })
})

describe('usage shape', () => {
  it('refuses a fractional or negative count', () => {
    expect(() => checkUsageShape({ inputTokens: 1.5, outputTokens: 2 })).toThrow(
      /inputTokens is 1.5/,
    )
    expect(() => checkUsageShape({ inputTokens: 1, outputTokens: 2, cacheReadTokens: -1 })).toThrow(
      /cacheReadTokens is -1/,
    )
  })
  it('refuses reasoning that outruns the output', () => {
    expect(() => checkUsageShape({ inputTokens: 1, outputTokens: 2, reasoningTokens: 3 })).toThrow(
      /more than outputTokens/,
    )
  })
})

describe('fixture files', () => {
  let folder: string | undefined
  afterEach(() => {
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true })
    folder = undefined
    vi.unstubAllGlobals()
  })

  it('round-trip through write and read, sorted by name', () => {
    folder = mkdtempSync(join(tmpdir(), 'whorl-provider-fixtures-'))
    writeProviderFixture(folder, toolFixture)
    writeProviderFixture(folder, textFixture)
    writeFileSync(join(folder, 'notes.txt'), 'not a fixture')
    expect(readProviderFixtures(folder)).toEqual([textFixture, toolFixture])
  })

  it('name the file whose fixture lacks a field', () => {
    folder = mkdtempSync(join(tmpdir(), 'whorl-provider-fixtures-'))
    writeFileSync(join(folder, 'broken.json'), JSON.stringify({ name: 'broken' }))
    expect(() => readProviderFixtures(folder ?? '')).toThrow(
      /broken.json: a provider fixture needs "input"/,
    )
  })

  it('are recorded from one real call, keeping only the content type', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        new Response(textFixture.response.body, {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson', 'x-request-id': 'req_secret' },
        }),
      ),
    )
    const recorded = await recordProviderFixture((h) => toyProvider(h), 'text', textFixture.input)
    expect(recorded).toEqual({
      ...textFixture,
      response: { ...textFixture.response, headers: { 'content-type': 'application/x-ndjson' } },
    })
  })
})
