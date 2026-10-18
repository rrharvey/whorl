/**
 * Mode 0, run ad hoc against one run: score a recorded run and hand back the
 * rows the scorers wrote.
 *
 * `createScoringProjection` is built to follow a conversation for as long as a
 * host runs, checkpointing as it goes. Here it follows exactly one run's
 * stream, waits for the fold to catch up, and stops — an in-memory store that
 * exists for the length of the call and nothing this projection does is ever
 * registered with a deletion gate.
 */

import { ulid, type RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { StreamHub } from '@rrharvey/whorl-log'
import {
  createScoringProjection,
  DEFAULT_SCORERS,
  MemoryEvalStore,
  type ScoreRecord,
  type Scorer,
} from '@rrharvey/whorl-eval'

export interface ScoreOptions {
  readonly scorers?: readonly Scorer[]
}

/** Every row this run's own set of scorers wrote for it. Empty for a run that never ended. */
export async function scoreRun(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: ScoreOptions = {},
): Promise<readonly ScoreRecord[]> {
  const hub = new StreamHub(driver)
  const store = new MemoryEvalStore()
  const projection = createScoringProjection({
    driver,
    hub,
    store,
    // A fresh name every call, for the same reason `cost.ts` mints one: this
    // store is thrown away when the call returns, and a checkpoint under a
    // reused name would leave the next call reading from a position its own
    // empty store never earned.
    reader: `devtools-score-${runId}-${ulid()}`,
    scorers: options.scorers ?? DEFAULT_SCORERS,
  })
  try {
    await projection.follow({ scope: 'run', ...scope, runId })
    return store.records()
  } finally {
    await projection.stop()
    await hub.close()
  }
}
