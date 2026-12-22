/**
 * Span and trace ids worked out from the log.
 *
 * An OpenTelemetry SDK normally gives each span a random id. A reader of a log
 * needs more than that. It may restart half-way through a run, a run may pause
 * on one machine and finish on another, and a sub-run is read from a stream of
 * its own. So every id here is a hash of an id the log already holds. Whoever
 * reads the run gets the same ids, a child can name its parent without having
 * seen it, and a span sent twice is the same span.
 */

import { createHash, randomBytes } from 'node:crypto'
import type { EventId, RunId, TraceId } from '@rharvey/whorl/events'
import type { StreamId } from '@rharvey/whorl/log'

const TRACE_ID = /^(?!0{32}$)[0-9a-f]{32}$/

function hash(kind: string, parts: readonly string[], length: number): string {
  return createHash('sha256')
    .update([kind, ...parts].join('\u0000'))
    .digest('hex')
    .slice(0, length)
}

/**
 * The OpenTelemetry trace id for a Whorl trace id. An id that already has the
 * OpenTelemetry form came from a caller's `traceparent` header and is used
 * unchanged, so the run joins the caller's trace. Any other id is hashed.
 *
 * @internal
 */
export function otelTraceId(traceId: TraceId): string {
  return TRACE_ID.test(traceId) ? traceId : hash('trace', [traceId], 32)
}

/**
 * The span id of a run.
 *
 * @internal
 */
export function runSpanId(stream: StreamId, runId: RunId): string {
  return hash('run', [stream.tenantId, stream.conversationId, runId], 16)
}

/**
 * The span id of a model call or a tool call, from the event that opened it. A
 * tool call that recovery ran a second time has a second opening event, so the
 * two attempts get two spans.
 *
 * @internal
 */
export function callSpanId(openedBy: EventId): string {
  return hash('call', [openedBy], 16)
}

/** The ids the next span takes. */
interface NextIds {
  readonly traceId: string
  readonly spanId: string
}

/**
 * The id generator to give an OpenTelemetry tracer provider, so that Whorl's
 * spans carry ids worked out from the log.
 *
 * Make one, pass it as the provider's `idGenerator`, and pass the same object
 * to {@link createOpenTelemetryReader} as `ids`. Every other span the provider
 * makes still gets a random id, so one provider can serve the whole
 * application.
 *
 * @stable
 */
export class SpanIds {
  #next: NextIds | undefined

  /** Called by the tracer provider for each new trace. */
  readonly generateTraceId = (): string => this.#next?.traceId ?? randomBytes(16).toString('hex')

  /** Called by the tracer provider for each new span. */
  readonly generateSpanId = (): string => this.#next?.spanId ?? randomBytes(8).toString('hex')

  /**
   * Runs `start` with these ids next in line. A tracer asks for ids before
   * `startSpan` returns, so no other span can take them.
   *
   * @internal
   */
  use<T>(next: NextIds, start: () => T): T {
    this.#next = next
    try {
      return start()
    } finally {
      this.#next = undefined
    }
  }
}
