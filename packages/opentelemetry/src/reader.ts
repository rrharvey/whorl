/**
 * The OpenTelemetry reader: it follows the log and sends each run, model call
 * and tool call to a tracer provider as a span.
 *
 * It is a projection whose store is somebody else's service. It saves its
 * place, so a restart sends what finished while it was down and does not send
 * again what it already handed over. It holds no records of its own, so there
 * is nothing here for a deletion to erase.
 */

import type { TracerProvider } from '@opentelemetry/api'
import type { ContentPart, TraceId } from '@rharvey/whorl/events'
import type { Projection, StorageDriver, StreamHub, StreamId } from '@rharvey/whorl/log'
import { createProjection } from '@rharvey/whorl/log/advanced'
import { endsRun } from '@rharvey/whorl/run/advanced'
import { GENAI_SCHEMA_URL } from './conventions.js'
import { createSpanFold, type ClosedSpan } from './fold.js'
import type { SpanIds } from './ids.js'

const DEFAULT_READER = 'opentelemetry'
const DEFAULT_MAX_AGE_MS = 60 * 60 * 1000
const TRACER_NAME = '@rharvey/whorl-opentelemetry'

/**
 * What the OpenTelemetry reader needs: the driver, the shared hub, a tracer
 * provider, and the {@link SpanIds} that provider was given.
 *
 * @stable
 */
export interface OpenTelemetryReaderConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  /**
   * Where spans go. The host builds it with its own exporter, processor and
   * resource, and with `ids` as its `idGenerator`. The host also flushes it
   * and shuts it down, after it stops this reader.
   */
  readonly tracerProvider: TracerProvider
  /** The same object the provider has as its `idGenerator`. */
  readonly ids: SpanIds
  /**
   * Keeps or drops whole traces by Whorl's trace id. Defaults to keeping every
   * one. `sampleRate` from `@rharvey/whorl/diagnostics/advanced` makes one from
   * a fraction. The provider's own sampler is asked as well.
   */
  readonly sample?: (traceId: TraceId) => boolean
  /**
   * Which kinds of tool content may leave, by content tag. Defaults to none.
   * With `tool-io`, a tool call's span carries its arguments and its result. A
   * part goes out only when every one of its tags is listed, and a part with no
   * tags never does.
   */
  readonly revealTags?: ReadonlySet<ContentPart['tags'][number]>
  /**
   * Whether a failed span carries the error's message beside its code.
   * Defaults to false, because a message can quote content, such as the start
   * of a reply that was not valid JSON or whatever a tool put in its error.
   */
  readonly revealErrorMessages?: boolean
  /**
   * A span that ended longer ago than this is not sent, in milliseconds.
   * Defaults to one hour. It stops a reader added to an existing database from
   * sending every run the database holds.
   */
  readonly maxAgeMs?: number
  /** The name checkpoints are saved under. Defaults to `opentelemetry`. */
  readonly reader?: string
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /** Called when a stream stops advancing, and when the provider throws. */
  readonly onError?: (error: unknown, stream?: StreamId) => void
  /** Injectable so a test gets fixed timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
}

/**
 * Creates the OpenTelemetry reader. It follows each conversation's runs and
 * sends one span per run, model call and tool call, named and labelled by the
 * OpenTelemetry GenAI semantic conventions.
 *
 * It never slows a run. It reads what the run already wrote, and hands each
 * finished span to the provider without waiting for it to be sent.
 *
 * @stable
 */
export function createOpenTelemetryReader(config: OpenTelemetryReaderConfig): Projection {
  const now = config.now ?? Date.now
  const maxAgeMs = config.maxAgeMs ?? DEFAULT_MAX_AGE_MS
  const options = {
    tracer: config.tracerProvider.getTracer(TRACER_NAME, undefined, {
      schemaUrl: GENAI_SCHEMA_URL,
    }),
    ids: config.ids,
    sample: config.sample ?? (() => true),
    revealTags: config.revealTags ?? new Set<never>(),
    revealErrorMessages: config.revealErrorMessages ?? false,
  }

  function report(error: unknown, stream?: StreamId): void {
    try {
      config.onError?.(error, stream)
    } catch {
      // A broken error callback must not take the reader with it.
    }
  }

  return createProjection<ClosedSpan>({
    driver: config.driver,
    hub: config.hub,
    reader: config.reader ?? DEFAULT_READER,
    endsStream: endsRun,
    openStream: ({ stream, driver }) =>
      // Everything a span needs is on a run's own stream.
      stream.scope === 'run' ? createSpanFold(stream, driver, options) : { fold: () => [] },
    store: {
      append({ records, stream }) {
        for (const { span, endTime } of records) {
          if (endTime < now() - maxAgeMs) continue
          try {
            span.end(new Date(endTime))
          } catch (error) {
            // A broken processor loses its span and does not stop the reader.
            report(error, stream)
          }
        }
        return Promise.resolve()
      },
    },
    ...(config.discoveryIntervalMs === undefined
      ? {}
      : { discoveryIntervalMs: config.discoveryIntervalMs }),
    onError: report,
  })
}
