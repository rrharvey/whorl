/**
 * Diagnostics: the sink that is not only a projection.
 *
 * The other four sinks read the durable log and nothing else. This one reads
 * three things — the log, the transient channel, and faults that could never
 * become events — and the third is why it is a package rather than a filter.
 *
 * It keeps no store. That is what makes it best-effort in fact rather than in
 * description: no store means no checkpoint, no checkpoint means it is a hub
 * subscriber rather than a projection, and a reader with no checkpoint must
 * never be listed in the deletion register. See `docs/diagnostics.md`.
 */

export type { ContentShape } from './content.js'
export { contentShape, contentShapes } from './content.js'

export type { Severity } from './severity.js'
export { severityOf } from './severity.js'

export type { Sampler } from './sample.js'
export { hashTrace, SAMPLE_ALL, sampleRate, tracePosition } from './sample.js'

export type {
  DeltaRecord,
  DiagnosticRecord,
  FailureDetail,
  FaultRecord,
  MeasurementRecord,
  TraceRecord,
} from './record.js'

export type { FaultDetail } from './fault.js'
export { classifyReaderFault, classifyWriteFault, messageOf } from './fault.js'

export type { DiagnosticSink } from './sink.js'
export { callbackSink, MemoryDiagnosticSink, NO_DIAGNOSTICS, safeSink } from './sink.js'

export type { TraceRecordInput } from './trace.js'
export { traceRecord } from './trace.js'

export type { DeltaSinkOptions, TeeOptions } from './tee.js'
export { deltaSink, tee } from './tee.js'

export type { JsonlSinkOptions } from './jsonl.js'
export { JsonlDiagnosticSink, readJsonlTail } from './jsonl.js'

export type { DiagnosticsReader, DiagnosticsReaderConfig } from './reader.js'
export { createDiagnosticsReader } from './reader.js'

export type { LagWatch, LagWatchConfig } from './lag-watch.js'
export { watchReaderLag } from './lag-watch.js'

export type { StalledRun, StalledRunQuery } from './stalled.js'
export { findStalledRuns, MODEL_REQUEST_STARTED } from './stalled.js'

export type { Measurement, MeasurementReporter, MeasurementReporterConfig } from './measurement.js'
export { CLIENT_TTFT, measurementReporter } from './measurement.js'
