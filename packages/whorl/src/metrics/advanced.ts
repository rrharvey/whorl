/**
 * The advanced exports that go with `@rharvey/whorl/metrics`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { createMetricsFold, type MetricsFoldOptions } from './fold.js'
export { DEFAULT_METRICS_READER } from './projection.js'
export { totalUp } from './store.js'
export { type TokenSums } from './host-cost.js'
