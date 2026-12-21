import { readProviderFixtures, runProviderConformance } from '@rharvey/whorl-testing/providers'
import {
  CHAT_FIXTURES,
  chatProvider,
  responsesProvider,
  RESPONSES_FIXTURES,
} from './conformance.test-support.js'

// Both providers play back exchanges recorded from OpenAI's API by
// `record-fixtures.live.test.ts`.
runProviderConformance('OpenAI Responses', (harness) => responsesProvider(harness), {
  fixtures: readProviderFixtures(RESPONSES_FIXTURES),
})

runProviderConformance('Chat Completions', (harness) => chatProvider(harness), {
  fixtures: readProviderFixtures(CHAT_FIXTURES),
})
