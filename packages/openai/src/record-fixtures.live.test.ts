/**
 * Records the provider kit's fixtures for both OpenAI providers, from real
 * calls. It costs a few cents and rewrites `fixtures/`, so it runs only when
 * `WHORL_RECORD_FIXTURES=1` is set as well as a key:
 *
 * ```sh
 * WHORL_RECORD_FIXTURES=1 pnpm test:live packages/openai/src/record-fixtures.live.test.ts
 * ```
 *
 * `OPENAI_API_KEY` is the key, and `OPENAI_BASE_URL` points both at a proxy
 * when set. Read the changed files before committing them: a fixture expects
 * whatever the adapter made of the answer.
 */

import {
  providerFixtureInputs,
  recordProviderFixture,
  writeProviderFixture,
} from '@rharvey/whorl-testing/providers'
import { describe, expect, it } from 'vitest'
import {
  CHAT_FIXTURES,
  CHAT_MODEL,
  chatProvider,
  responsesProvider,
  RESPONSES_FIXTURES,
  type Connection,
} from './conformance.test-support.js'
import { DEFAULT_MODEL } from './render.js'

const KEY = process.env['OPENAI_API_KEY']
const BASE_URL = process.env['OPENAI_BASE_URL']
const RECORD = process.env['WHORL_RECORD_FIXTURES'] === '1' && KEY !== undefined
const connection: Connection = {
  apiKey: KEY ?? '',
  ...(BASE_URL === undefined ? {} : { baseURL: BASE_URL }),
}

describe.skipIf(!RECORD)('record the OpenAI provider fixtures', () => {
  it.each(providerFixtureInputs(DEFAULT_MODEL))('Responses: $name', async ({ name, input }) => {
    const fixture = await recordProviderFixture(
      (h) => responsesProvider(h, connection),
      name,
      input,
    )
    expect(fixture.response.status).toBe(200)
    writeProviderFixture(RESPONSES_FIXTURES, fixture)
  })

  it.each(providerFixtureInputs(CHAT_MODEL))('Chat Completions: $name', async ({ name, input }) => {
    const fixture = await recordProviderFixture((h) => chatProvider(h, connection), name, input)
    expect(fixture.response.status).toBe(200)
    writeProviderFixture(CHAT_FIXTURES, fixture)
  })
})
