# @rrharvey/whorl-metrics API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-metrics.md) has the full comments.

- interface `CostBreakdown`: What a figure cost, split into input, output, cache and other meters.
- type `CostFigure`: What a call cost, or why nobody can say.
- function `createHostRecorder(options: HostRecorderOptions): HostRecorder`: Creates a host recorder.
- function `createMetricsFold(start: StreamStart, options: MetricsFoldOptions): Promise<StreamFold<MetricsRecord>>`: Builds the fold for one stream.
- function `createMetricsProjection(config: MetricsProjectionConfig): Projection`: Creates the metrics reader.
- const `DEFAULT_METRICS_READER: "metrics"`: The reader name the metrics reader saves its position under, unless given another.
- type `HostCost`: What one host record cost, and on what grounds.
- interface `HostModelUsage`: The token counts of a model call the host made, and which model made it.
- interface `HostRecord`: One thing a host recorded under a run, such as a paid call a tool made.
- interface `HostRecordContext`: Where a record was made.
- interface `HostRecorder`: Records the work a tool does inside its call, such as a paid outside call, keyed by the run and tool call.
- interface `HostRecorderOptions`: Where a host recorder writes, its clock, and whether it keeps request bodies.
- interface `HostRecordItem`: What the work reports about itself while it runs.
- type `HostRecordsProvider`: Answers with every record the host holds for these runs, in any order.
- interface `HostRecordStart`: What the work names about itself before it starts.
- interface `HostRecordStore`: Where a recorder keeps its rows.
- class `MemoryHostRecordStore`: Rows in a `Map`, which last as long as the process.
- class `MemoryMetricsStore`: A metrics store that keeps everything in a Map.
- interface `MeteredSpend`: A quantity of something paid for that is not a model call, such as one search query against a paid API, named the way the price sheet names it.
- interface `MeterPrice`: One unit of a named meter, in the sheet's currency.
- const `METRICS_VERSION: 2`: The version of the derivation rules this build ships.
- type `MetricsBatch`: The metrics rows one batch of events produced, written together with the reader's new position.
- interface `MetricsFoldOptions`: Settings for `createMetricsFold`.
- type `MetricsProjection`: The metrics reader: it turns model calls, tool calls, steps and runs into metrics rows.
- interface `MetricsProjectionConfig`: What the metrics reader needs: the driver, the shared hub, the store, and an optional price sheet.
- type `MetricsRecord`: Any metrics row: a model call, a tool call, a step or a run.
- interface `MetricsRecordCommon`: The fields every metrics row carries.
- type `MetricsStore`: Keyed by record id and reader name, so folding the same event twice leaves one row.
- interface `MetricsTotals`: Counts, tokens, time and cost summed over a set of metrics rows.
- interface `ModelCallMetrics`: One model call's tokens, timing, outcome and cost.
- interface `ModelPrice`: Rates per million tokens, which is how providers publish them.
- interface `PricedModel`: Which model a figure is being priced for.
- function `priceHostRecord(record: HostRecord, sheet: PriceSheet | undefined): HostCost`: Prices one host record, or says why it could not.
- interface `PriceSheet`: Turns token counts and other quantities into money, for each provider and model.
- interface `PriceSheetSpec`: The prices a static price sheet holds, with the version stamped on every figure it prices.
- function `priceSpend(spend: readonly MeteredSpend[], sheet: PriceSheet | undefined): CostFigure`: Prices quantities that are not model calls, or says why it could not.
- function `priceUsage(usage: NormalizedUsage | undefined, sheet: PriceSheet | undefined, model: PricedModel | undefined): CostFigure`: Prices one response's usage, or says why it could not.
- interface `RunMetrics`: One run's outcome, timing, step count and cost.
- function `staticPriceSheet(spec: PriceSheetSpec): PriceSheet`: A sheet from a plain table.
- interface `StepMetrics`: One step's outcome and timing.
- interface `TokenSums`: The four token counts, summed.
- interface `ToolCallMetrics`: One tool call's outcome and timing.
- interface `TotalsQuery`: Which metrics rows to sum: by reader, conversation or run, with or without the runs beneath.
- function `totalUp(records: readonly MetricsRecord[], query: TotalsQuery): MetricsTotals`: Adds up whichever rows the query selects.
- type `UnpricedReason`: Why a figure has no cost.
- type `UsageBasis`: Where a row's token counts came from.
- interface `UsageEstimateInput`: What a host-supplied estimator is told about a partial it might fill in.
