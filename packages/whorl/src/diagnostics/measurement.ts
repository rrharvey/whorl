/**
 * Numbers measured somewhere the framework was not.
 *
 * Client-perceived time to first token is what this exists for. The metrics
 * projection's own figure is measured at the model adapter — one process, one
 * clock, no skew between the request and the first token. The client's number
 * additionally includes the transient channel, the network, and its own render
 * loop. Those are different measurements taken in different places, and mixing
 * them would quietly change what the metrics field means.
 *
 * Nothing here becomes a log event. An event is a record of something the
 * framework saw, and a number a client asserts about its own render loop is not
 * that. It also must not be trusted the way an event is: it arrives from the
 * least trusted consumer, so `source` is stamped by the receiver rather than
 * taken from the report.
 */

import type { ConversationId, RunId, TraceId } from '../events/index.js'
import type { MeasurementRecord } from './record.js'
import type { DiagnosticSink } from './sink.js'
import { safeSink } from './sink.js'

/**
 * The name a client-measured time to first token is reported under.
 *
 * @internal
 */
export const CLIENT_TTFT = 'client.ttft.ms'

/**
 * A number measured outside the log, such as a client's time to first token.
 *
 * @stable
 */
export interface Measurement {
  readonly name: string
  readonly value: number
  readonly traceId?: TraceId
  readonly conversationId?: ConversationId
  readonly runId?: RunId
}

/**
 * The sink a {@link MeasurementReporter} sends to.
 *
 * @stable
 */
export interface MeasurementReporterConfig {
  readonly sink: DiagnosticSink
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * Sends measurements to the diagnostics sink, marked with where they came from.
 *
 * @stable
 */
export interface MeasurementReporter {
  /** Records a number a client reported about itself. */
  fromClient(measurement: Measurement): void
  /** Records a number the host measured. */
  fromHost(measurement: Measurement): void
}

/**
 * Creates a {@link MeasurementReporter}. A value that is not a finite number is dropped.
 *
 * @stable
 */
export function measurementReporter(config: MeasurementReporterConfig): MeasurementReporter {
  const sink = safeSink(config.sink)
  const now = config.now ?? Date.now

  function report(measurement: Measurement, source: MeasurementRecord['source']): void {
    // A number that is not a number is dropped rather than forwarded. This is
    // the one input that comes from outside, so it is the one that has to
    // check.
    if (!Number.isFinite(measurement.value)) return
    sink.emit({
      kind: 'measurement',
      name: measurement.name,
      value: measurement.value,
      ...(measurement.traceId === undefined ? {} : { traceId: measurement.traceId }),
      ...(measurement.conversationId === undefined
        ? {}
        : { conversationId: measurement.conversationId }),
      ...(measurement.runId === undefined ? {} : { runId: measurement.runId }),
      source,
      at: now(),
      severity: 'info',
    })
  }

  return {
    fromClient: (measurement) => report(measurement, 'client'),
    fromHost: (measurement) => report(measurement, 'host'),
  }
}
