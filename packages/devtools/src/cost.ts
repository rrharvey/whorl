/**
 * What a conversation, or one run inside it, cost — the metrics projection,
 * run ad hoc against one stream and torn down once it has caught up.
 *
 * A price sheet is host policy `metrics-and-cost.md` deliberately ships none
 * of, so `CostOptions.prices` is how a caller supplies its own; left out,
 * every figure reads `unpriced` and tokens still show.
 */

import { ulid, type RunId } from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { StreamHub } from '@rharvey/whorl-log'
import {
  createMetricsProjection,
  MemoryMetricsStore,
  type MetricsTotals,
  type PriceSheet,
} from '@rharvey/whorl-metrics'

export interface CostOptions {
  readonly prices?: PriceSheet
}

export interface CostReport {
  readonly totals: MetricsTotals
}

/** Everything a conversation has spent, sub-runs included. */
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

/** What one run cost, not following sub-runs — a compaction or a judge is its own row. */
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

async function withMetrics<T>(
  driver: StorageDriver,
  scope: ConversationScope,
  options: CostOptions,
  read: (store: MemoryMetricsStore) => T,
): Promise<T> {
  const hub = new StreamHub(driver)
  const store = new MemoryMetricsStore()
  const projection = createMetricsProjection({
    driver,
    hub,
    store,
    // A fresh name every call. This store is thrown away when the call
    // returns, but a checkpoint on the driver outlives it — reusing a name
    // would make the next ad hoc call inherit a position pointing past
    // everything its own, empty, store has ever seen.
    reader: `devtools-cost-${ulid()}`,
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
