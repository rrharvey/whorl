# @rrharvey/whorl-diagnostics API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-diagnostics.md) has the full comments.

- function `callbackSink(write: (record: DiagnosticRecord) => void): DiagnosticSink`: Sends everything to a callback, which is usually a host's logger.
- function `classifyReaderFault(error: unknown, reader: string): FaultDetail`: A record below a checkpoint that could not be read, as a fault.
- function `classifyWriteFault(error: unknown): FaultDetail`: Turns a caught error into a fault, for the places the framework hands one back rather than reporting it itself.
- const `CLIENT_TTFT: "client.ttft.ms"`: The name a client-measured time to first token is reported under.
- function `contentShape(part: ContentPart): ContentShape`: The four metadata fields, copied off a part by name.
- interface `ContentShape`: One piece of content, as its size, type, hash, and tags.
- function `contentShapes(payload: unknown): readonly ContentShape[]`: Every `ContentPart` anywhere in a payload, as shapes.
- function `createDiagnosticsReader(config: DiagnosticsReaderConfig): DiagnosticsReader`: Creates the diagnostics reader.
- interface `DeltaRecord`: One transient event — a token delta, or a partial tool argument.
- function `deltaSink(options: DeltaSinkOptions): TransientSink`: A transient sink that reports deltas to diagnostics.
- interface `DeltaSinkOptions`: The diagnostics sink streamed deltas go to, and the sampler that picks which traces are kept.
- type `DiagnosticRecord`: Any record diagnostics hands to a sink.
- interface `DiagnosticSink`: Where diagnostic records go.
- interface `DiagnosticsReader`: The diagnostics reader.
- interface `DiagnosticsReaderConfig`: What the diagnostics reader needs: the driver, the shared hub, the sink, and an optional sampler.
- interface `FailureDetail`: What a `*.failed` payload carries, copied out because every one of them shares a shape.
- type `FaultDetail`: What went wrong, for each kind of fault diagnostics reports.
- interface `FaultRecord`: Something broke in a place that could not write an event about it.
- function `findStalledRuns(query: StalledRunQuery): Promise<readonly StalledRun[]>`: Every run stream under one conversation whose last record leaves a span open.
- function `hashTrace(traceId: string): number`: FNV-1a, 32-bit, with a mixing step on the end.
- class `JsonlDiagnosticSink`: A sink that writes diagnostic records to a file, one JSON record per line.
- interface `JsonlSinkOptions`: Where a JsonlDiagnosticSink writes, and how it batches.
- interface `LagWatch`: A running check on how far readers are behind.
- interface `LagWatchConfig`: Which readers and streams to watch, where to report, and how often.
- interface `Measurement`: A number measured outside the log, such as a client's time to first token.
- interface `MeasurementRecord`: A number measured somewhere the framework was not.
- function `measurementReporter(config: MeasurementReporterConfig): MeasurementReporter`: Creates a MeasurementReporter.
- interface `MeasurementReporter`: Sends measurements to the diagnostics sink, marked with where they came from.
- interface `MeasurementReporterConfig`: The sink a MeasurementReporter sends to.
- class `MemoryDiagnosticSink`: Collects records in memory.
- function `messageOf(error: unknown): string`: The message of a thrown value, whether or not it is an `Error`.
- const `MODEL_REQUEST_STARTED: "model.request.started"`: The event a stalled run's stream ends on.
- const `NO_DIAGNOSTICS: DiagnosticSink`: Discards everything.
- function `readJsonlTail(path: string, limit: number): Promise<readonly DiagnosticRecord[]>`: The last `limit` records in a file, oldest first.
- function `safeSink(sink: DiagnosticSink): DiagnosticSink`: Wraps a sink so a throw cannot escape into whatever was reporting.
- const `SAMPLE_ALL: Sampler`: Keeps everything.
- type `Sampler`: Whether this trace is kept.
- function `sampleRate(rate: number): Sampler`: Keeps `rate` of all traces, as a fraction from 0 to 1.
- type `Severity`: `error` is something broke, `warn` is something nobody answered, `info` is everything else.
- function `severityOf(type: string): Severity`: The severity of one event type, such as `model.response.failed`.
- interface `StalledRun`: A run stream that ends on an event that should have been followed by more.
- interface `StalledRunQuery`: Which conversation to look in, and which last event types count as stalled.
- function `tee(sinks: readonly TransientSink[], options: TeeOptions): TransientSink`: One sink that feeds several.
- interface `TeeOptions`: Where to report a sink that throws.
- function `tracePosition(traceId: string): number`: Where a trace falls in `[0, 1)`.
- function `traceRecord(input: TraceRecordInput): TraceRecord`: Turns a durable event into a trace record, with its severity and the shape of any content.
- interface `TraceRecord`: One durable event from a sampled trace.
- interface `TraceRecordInput`: An event, the stream it came from, and when diagnostics saw it.
- function `watchReaderLag(config: LagWatchConfig): LagWatch`: Starts sweeping on an interval.
