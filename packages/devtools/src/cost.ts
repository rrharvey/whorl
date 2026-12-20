/**
 * What a conversation, or one run inside it, cost — the metrics projection,
 * run ad hoc against one stream and torn down once it has caught up.
 *
 * Prices are the host's business, so Whorl ships no price sheet. A caller
 * passes its own in `CostOptions.prices`. Without one, every figure reads
 * `unpriced` and the token counts still show.
 */

import type { DurableEvent, RunId } from '@rrharvey/whorl/events'
import type { ConversationScope, StorageDriver, StreamId } from '@rrharvey/whorl/log'
import { StreamHub } from '@rrharvey/whorl/log'
import {
  createMetricsProjection,
  MemoryMetricsStore,
  type MetricsRecord,
  type MetricsTotals,
  type PriceSheet,
} from '@rrharvey/whorl/metrics'
import { createMetricsFold } from '@rrharvey/whorl/metrics/advanced'
import { withScratchCheckpoints } from './scratch.js'

/** The reader name these ad hoc rows carry. Nothing stores them, so no checkpoint uses it. */
const COST_READER = 'devtools-cost'

/**
 * The price sheet to turn token counts into money. Without one, every cost reads as unpriced.
 *
 * @internal
 */
export interface CostOptions {
  readonly prices?: PriceSheet
}

/**
 * What a conversation or run spent.
 *
 * @advanced
 */
export interface CostReport {
  readonly totals: MetricsTotals
}

/**
 * Everything a conversation has spent, sub-runs included.
 *
 * @internal
 */
export async function conversationCost(
  driver: StorageDriver,
  scope: ConversationScope,
  options: CostOptions = {},
): Promise<CostReport> {
  const totals = await withMetrics(driver, scope, options, (store) =>
    store.totals({ conversationId: scope.conversationId }),
  )
  return { totals }
}

/**
 * What one run cost, not following sub-runs — a compaction or a judge is its own row.
 *
 * @internal
 */
export async function runCost(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: CostOptions = {},
): Promise<CostReport> {
  const totals = await withMetrics(driver, scope, options, (store) =>
    store.totals({ conversationId: scope.conversationId, runId, includeSubRuns: false }),
  )
  return { totals }
}

/** One stream's events, already read by the caller. */
export interface ReadStream {
  readonly stream: StreamId
  readonly events: readonly DurableEvent[]
}

/**
 * The metrics rows for streams the caller has already read.
 *
 * It runs the same fold the metrics projection runs, so its figures match
 * {@link conversationCost} and {@link runCost} row for row. The timeline uses it
 * because it reads every stream anyway, and a second pass through the
 * projection would read them all again on every refresh. Add the rows up with
 * `totalUp` from `@rrharvey/whorl/metrics`.
 */
export async function metricsOf(
  driver: StorageDriver,
  streams: readonly ReadStream[],
  options: CostOptions = {},
): Promise<readonly MetricsRecord[]> {
  const signal = new AbortController().signal
  const records: MetricsRecord[] = []
  for (const { stream, events } of streams) {
    // A run's fold looks one record into its stream before it starts, to learn
    // whether the run is still open. That is one short read per stream.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const fold = await createMetricsFold(
      // Checkpoint 0 tells the fold it has read nothing, so it folds every event.
      { stream, checkpointSeq: 0, driver, signal },
      {
        reader: COST_READER,
        ...(options.prices === undefined ? {} : { prices: options.prices }),
      },
    )
    const from = fold.fromSeq ?? 1
    for (const event of events) if (event.seq >= from) records.push(...fold.fold(event))
  }
  return records
}

async function withMetrics<T>(
  driver: StorageDriver,
  scope: ConversationScope,
  options: CostOptions,
  read: (store: MemoryMetricsStore) => T,
): Promise<T> {
  // The projection saves its position through the driver it is given. This one
  // keeps positions in memory, so the call leaves no checkpoint in the database.
  const scratch = withScratchCheckpoints(driver)
  const hub = new StreamHub(scratch)
  const store = new MemoryMetricsStore()
  const projection = createMetricsProjection({
    driver: scratch,
    hub,
    store,
    reader: COST_READER,
    ...(options.prices === undefined ? {} : { prices: options.prices }),
  })
  try {
    await projection.followConversation(scope)
    return read(store)
  } finally {
    await projection.stop()
    await hub.close()
  }
}
