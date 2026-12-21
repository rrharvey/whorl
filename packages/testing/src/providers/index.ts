/**
 * The kit that qualifies a model provider.
 *
 * `runProviderConformance` takes a provider factory and a set of recorded
 * exchanges, and registers vitest cases that check the renderer writes the
 * recorded bytes and reads nothing else, and that the adapter streams deltas
 * in order, keeps what arrived when a stream breaks, normalizes usage, and
 * retries the way the run loop expects. `recordProviderFixture` makes a
 * fixture from one real call.
 *
 * @packageDocumentation
 */

export {
  readProviderFixtures,
  recordProviderFixture,
  writeProviderFixture,
  type ExpectedResponse,
  type ExpectedToolCall,
  type ProviderFactory,
  type ProviderFixture,
  type ProviderHarness,
  type RecordedResponse,
} from './fixture.js'
export { runProviderConformance, type ProviderConformanceOptions } from './suite.js'
export { providerFixtureInputs, type FixtureInput } from './inputs.js'
