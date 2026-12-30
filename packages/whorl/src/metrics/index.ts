/**
 * The metrics projection: what a conversation cost, and how long it took.
 *
 * Like audit, this is a reader of the durable log rather than a second path
 * through the run loop. Almost everything a metrics system wants is already
 * derivable from events written for other reasons, so this computes it instead
 * of recording it again — model latency from a request and its response, time
 * to first token from the adapter's own stamp, tool latency from the duration
 * the event already states, and run totals as a query over the rows.
 *
 * Cost is derived and never recorded. Events hold tokens and versions; a price
 * sheet is policy applied to them, and it lives here where it can be corrected
 * and re-run. The framework ships the mechanism and none of the numbers.
 *
 * The host recorder is the one part that reads no log. A tool handler calls it
 * to record an outside call whorl never sees, and its rows go in a store beside
 * the log. It lives here because its rows are priced with the same sheet.
 *
 * @packageDocumentation
 */

export { type UsageEstimateInput } from './fold.js'

export {
  priceSpend,
  priceUsage,
  staticPriceSheet,
  type MeteredSpend,
  type MeterPrice,
  type ModelPrice,
  type PriceSheet,
  type PriceSheetSpec,
  type PricedModel,
} from './price.js'

export { createMetricsProjection, type MetricsProjectionConfig } from './projection.js'

export {
  METRICS_VERSION,
  type CostBreakdown,
  type CostFigure,
  type MetricsRecord,
  type MetricsRecordCommon,
  type ModelCallMetrics,
  type RunMetrics,
  type StepMetrics,
  type ToolCallMetrics,
  type UnpricedReason,
  type UsageBasis,
} from './record.js'

export {
  MemoryMetricsStore,
  type MetricsBatch,
  type MetricsStore,
  type MetricsTotals,
  type TotalsQuery,
} from './store.js'

export type {
  HostModelAttempt,
  HostModelCall,
  HostModelFailure,
  HostModelMessage,
  HostModelPart,
  HostModelRequest,
  HostModelResponse,
  HostModelUsage,
  HostRecord,
  HostRecordsProvider,
} from './host-record.js'

export { priceHostRecord, type HostCost } from './host-cost.js'

export {
  createHostRecorder,
  MemoryHostRecordStore,
  type HostRecordContext,
  type HostRecorder,
  type HostRecorderOptions,
  type HostRecordItem,
  type HostRecordStart,
  type HostRecordStore,
} from './host-recorder.js'
