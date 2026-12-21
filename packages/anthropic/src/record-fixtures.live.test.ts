/**
 * Records the provider kit's fixtures for the Anthropic provider, from real
 * calls. It costs a few cents and rewrites `fixtures/`, so it runs only when
 * `WHORL_RECORD_FIXTURES=1` is set as well as a key:
 *
 * ```sh
 * WHORL_RECORD_FIXTURES=1 pnpm test:live packages/anthropic/src/record-fixtures.live.test.ts
 * ```
 *
 * `ANTHROPIC_API_KEY` is the key. `ANTHROPIC_BASE_URL` sends the calls through
 * a proxy when set. Read the changed files before committing them: a fixture
 * expects whatever the adapter made of the answer.
 */

import {
  providerFixtureInputs,
  recordProviderFixture,
  writeProviderFixture,
} from '@rharvey/whorl-testing/providers'
import { describe, expect, it } from 'vitest'
import {
  anthropicConformanceProvider,
  FIXTURES,
  type Connection,
} from './conformance.test-support.js'
import { DEFAULT_MODEL } from './render.js'

const KEY = process.env['ANTHROPIC_API_KEY']
const BASE_URL = process.env['ANTHROPIC_BASE_URL']
const RECORD = process.env['WHORL_RECORD_FIXTURES'] === '1' && KEY !== undefined
const connection: Connection = {
  apiKey: KEY ?? '',
  ...(BASE_URL === undefined || BASE_URL === '' ? {} : { baseURL: BASE_URL }),
}

describe.skipIf(!RECORD)('record the Anthropic provider fixtures', () => {
  it.each(providerFixtureInputs(DEFAULT_MODEL))('$name', async ({ name, input }) => {
    const fixture = await recordProviderFixture(
      (harness) => anthropicConformanceProvider(harness, connection),
      name,
      input,
    )
    expect(fixture.response.status).toBe(200)
    writeProviderFixture(FIXTURES, fixture)
  })
})
