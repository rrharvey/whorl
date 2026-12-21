import { readProviderFixtures, runProviderConformance } from '@rharvey/whorl-testing/providers'
import { anthropicConformanceProvider, FIXTURES } from './conformance.test-support.js'

// `text`, `tool-call` and `tool-result` are real recordings, made by
// `record-fixtures.live.test.ts`. `reasoning` is built by hand in the Messages
// stream format, because a recorded answer thinks only when the model chooses
// to, and the kit has to see a thinking block come back as reasoning.
runProviderConformance('Anthropic', (harness) => anthropicConformanceProvider(harness), {
  fixtures: readProviderFixtures(FIXTURES),
  errorBody: (status) =>
    JSON.stringify({
      type: 'error',
      error: { type: `http_${String(status)}`, message: `status ${String(status)}` },
    }),
})
