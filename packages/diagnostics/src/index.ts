/**
 * Diagnostics reports what went wrong in a run to a destination the host
 * chooses.
 *
 * It reads three things. It reads the durable log, the streamed text that never
 * reaches the log, and faults that cannot become events, such as a write
 * rejected because a newer writer took over.
 *
 * It keeps no store and saves no position. It subscribes to the shared stream
 * hub and hands each record on. A reader with no saved position counts as
 * position 0, so a host must never list diagnostics in the deletion register.
 * Listing it would hold back every deletion in the tenant.
 *
 * @packageDocumentation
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
