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

import type { RunId } from '@rrharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl/log'
import { StreamHub } from '@rrharvey/whorl/log'
import {
  createScoringProjection,
  DEFAULT_SCORERS,
  MemoryEvalStore,
  type ScoreRecord,
  type AnyScorer,
} from '@rrharvey/whorl/eval'
import { withScratchCheckpoints } from './scratch.js'

/**
 * The scorers to run. Defaults to the eval package's default scorers.
 *
 * @advanced
 */
export interface ScoreOptions {
  readonly scorers?: readonly AnyScorer[]
}

/**
 * Every row this run's own set of scorers wrote for it. Empty for a run that never ended.
 *
 * @advanced
 */
export async function scoreRun(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: ScoreOptions = {},
): Promise<readonly ScoreRecord[]> {
  // The projection saves its position through the driver it is given. This one
  // keeps positions in memory, so the call leaves no checkpoint in the database.
  const scratch = withScratchCheckpoints(driver)
  const hub = new StreamHub(scratch)
  const store = new MemoryEvalStore()
  const projection = createScoringProjection({
    driver: scratch,
    hub,
    store,
    reader: 'devtools-score',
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
