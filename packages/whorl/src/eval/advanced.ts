/**
 * The advanced exports that go with `@rharvey/whorl/eval`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { ReplayError } from './replay.js'
export { recordId } from './fold.js'
export { DEFAULT_SCORING_READER } from './projection.js'
export { recipeMatches, toolCalled, toolSucceeded } from './scorers.js'
export { summarize } from './store.js'
export type { CaseId, DatasetId } from './case.js'
export { listRecordedRuns } from './sample.js'
export { VariantError } from './variant.js'
export { ExperimentError, readDeclaration, type ExperimentId } from './experiment.js'
export { resolveExperiment, wrongTenant } from './experiment-store.js'
export { distributionsOf } from './distribution.js'
