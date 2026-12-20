/**
 * The metrics projection: the fifth reader of the log.
 *
 * It is not a second instrumentation path threaded through the run loop.
 * Metrics code sprinkled through a loop is the most common way a framework ends
 * up with a latency number that disagrees with its own trace, so everything
 * here is derived from events that were already being written for other
 * reasons.
 *
 * Two things come free from the machinery underneath, and both are worth
 * knowing before a host wires this up.
 *
 * **The deletion gate is generic over reader names**, so a host running this
 * adds `{ reader: 'metrics' }` to the register it passes `checkDeletionGate`
 * and nothing else changes. The consequence is that destruction now waits for
 * two readers, and a stalled metrics reader holds a deletion exactly as a
 * stalled audit reader does. `readerLag` answers how far behind it is.
 *
 * **A checkpoint stays a read position.** A stream this projection keeps
 * nothing from still advances to the end, which the gate depends on completely
 * — most conversation streams hold almost nothing metrics wants, and a reader
 * that only saved its place after writing a row would sit at zero on them
 * forever, so no conversation could ever be destroyed.
 */

import { type Projection, type StorageDriver, type StreamHub, type StreamId } from '../log/index.js'
import { createProjection } from '../log/projection.js'
import { createMetricsFold, type UsageEstimateInput } from './fold.js'
import type { PriceSheet } from './price.js'
import { type NormalizedUsage } from '../run/index.js'
import { endsRun } from '../run/events.js'
import type { MetricsRecord } from './record.js'
import type { MetricsStore } from './store.js'

/**
 * The reader name the metrics reader saves its position under, unless given another.
 *
 * @internal
 */
export const DEFAULT_METRICS_READER = 'metrics'

/**
 * The metrics reader: it turns model calls, tool calls, steps and runs into metrics rows.
 *
 * @internal
 */
export type MetricsProjection = Projection

/**
 * What the metrics reader needs: the driver, the shared hub, the store, and an
 * optional price sheet.
 *
 * @stable
 */
export interface MetricsProjectionConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly store: MetricsStore
  /** Defaults to {@link DEFAULT_METRICS_READER}. Give a rebuild its own name. */
  readonly reader?: string
  /**
   * No sheet means every cost figure reads `unpriced` with the reason on it.
   * Tokens, latency and time to first token all land either way.
   */
  readonly prices?: PriceSheet
  /** Fills in usage a provider did not report on an interrupted response. */
  readonly estimateUsage?: (input: UsageEstimateInput) => NormalizedUsage | undefined
  /**
   * How far back a restart may re-read to rebuild a span it was part-way
   * through. Defaults to the start of the stream, which is where a run's own
   * span begins.
   */
  readonly maxRewind?: number
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /**
   * Called when a stream stops advancing, and when a record below the
   * checkpoint could not be read.
   */
  readonly onError?: (error: unknown, stream?: StreamId) => void
}

/**
 * Creates the metrics reader. It follows each conversation's streams and writes
 * one row per closed span.
 *
 * @stable
 */
export function createMetricsProjection(config: MetricsProjectionConfig): MetricsProjection {
  const reader = config.reader ?? DEFAULT_METRICS_READER
  return createProjection<MetricsRecord>({
    driver: config.driver,
    hub: config.hub,
    store: config.store,
    reader,
    endsStream: endsRun,
    openStream: (start) =>
      createMetricsFold(start, {
        reader,
        ...(config.prices === undefined ? {} : { prices: config.prices }),
        ...(config.estimateUsage === undefined ? {} : { estimateUsage: config.estimateUsage }),
        ...(config.maxRewind === undefined ? {} : { maxRewind: config.maxRewind }),
      }),
    ...(config.discoveryIntervalMs === undefined
      ? {}
      : { discoveryIntervalMs: config.discoveryIntervalMs }),
    ...(config.onError === undefined ? {} : { onError: config.onError }),
  })
}
