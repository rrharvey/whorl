import { readProviderFixtures, runProviderConformance } from '@rharvey/whorl-testing/providers'
import { anthropicConformanceProvider, FIXTURES } from './conformance.test-support.js'

// The fixtures are in the Messages API's stream format.
// `record-fixtures.live.test.ts` replaces them with real recordings.
runProviderConformance('Anthropic', (harness) => anthropicConformanceProvider(harness), {
  fixtures: readProviderFixtures(FIXTURES),
  errorBody: (status) =>
    JSON.stringify({
      type: 'error',
      error: { type: `http_${String(status)}`, message: `status ${String(status)}` },
    }),
})
