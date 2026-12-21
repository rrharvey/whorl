/**
 * The Anthropic provider, built over the provider kit's harness, for the
 * conformance tests and for recording their fixtures.
 */

import Anthropic from '@anthropic-ai/sdk'
import type { ProviderHarness } from '@rharvey/whorl-testing/providers'
import type { ModelProvider } from '@rharvey/whorl/run'
import { anthropicAdapter } from './adapter.js'
import { anthropicRenderer } from './render.js'

/** Where the recorded exchanges live. */
export const FIXTURES = new URL('../fixtures/', import.meta.url)

/** Real connection settings, for recording. The conformance run needs none. */
export interface Connection {
  readonly apiKey?: string
  readonly baseURL?: string
}

export function anthropicConformanceProvider(
  harness: ProviderHarness,
  connection: Connection = {},
): ModelProvider {
  const client = new Anthropic({
    apiKey: connection.apiKey ?? 'sk-ant-conformance',
    // Always set, so a conformance run never picks up `ANTHROPIC_BASE_URL`
    // from the environment. Recording passes the variable in on purpose.
    baseURL: connection.baseURL ?? 'https://api.anthropic.com',
    fetch: harness.fetch,
  })
  return {
    renderer: anthropicRenderer,
    adapter: anthropicAdapter({
      client,
      now: harness.now,
      sleep: harness.sleep,
      random: harness.random,
    }),
  }
}
