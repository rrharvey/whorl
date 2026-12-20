/**
 * The scoring projection: mode 0 of the eval harness, and the sixth reader of
 * the log.
 *
 * It scores runs that already happened. No shim, no fixtures, no datasets, no
 * experiments — point a set of scorers at recorded production traffic and the
 * scoring is the whole product. That is the argument for building this part
 * first: it is useful on its own, and every later mode writes its results down
 * the same path.
 *
 * Two things come from the machinery underneath, and both matter before a host
 * wires this up.
 *
 * **The deletion gate is generic over reader names**, so a host running this
 * adds `{ reader: 'scores' }` to the register it passes `checkDeletionGate`.
 * The consequence is that destruction then waits for one more reader, and a
 * stalled scoring reader holds a deletion exactly as a stalled audit reader
 * does. Only do that with a store whose rows survive a restart, which
 * `MemoryEvalStore` does not and `SqliteEvalStore` does.
 *
 * **A checkpoint stays a read position.** A stream this projection scores
 * nothing on still advances to the end, which is what the gate depends on. Most
 * conversation streams hold nothing a scorer wants, and a reader that only
 * saved its place after writing a row would sit at zero on them forever.
 */

import { type Projection, type StorageDriver, type StreamHub, type StreamId } from '../log/index.js'
import { createProjection } from '../log/projection.js'
import { endsRun } from '../run/events.js'
import { createScoringFold } from './fold.js'
import type { ScoreRecord } from './record.js'
import type { AnyScorer } from './scorer.js'
import { DEFAULT_SCORERS } from './scorers.js'
import type { EvalStore } from './store.js'

/**
 * The reader name the scoring reader saves its position under, unless given another.
 *
 * @advanced
 */
export const DEFAULT_SCORING_READER = 'scores'

/**
 * The scoring reader: it scores each run as it finishes and writes the scores
 * to the eval store.
 *
 * @internal
 */
export type ScoringProjection = Projection

/**
 * What the scoring reader needs: the driver, the shared hub, the eval store,
 * and the scorers to run.
 *
 * @stable
 */
export interface ScoringProjectionConfig {
  readonly driver: StorageDriver
  readonly hub: StreamHub
  readonly store: EvalStore
  /**
   * Defaults to {@link DEFAULT_SCORING_READER}. Give a rebuild its own name.
   *
   * Any change to {@link ScoringProjectionConfig.scorers} needs one too — a new
   * version of a scorer, or simply another scorer in the list. A checkpoint
   * otherwise says the stream has been read already, and the runs that ended
   * before the change are never scored under it.
   */
  readonly reader?: string
  /** Defaults to {@link DEFAULT_SCORERS}. An empty list scores nothing and still checkpoints. */
  readonly scorers?: readonly AnyScorer[]
  /** How often a followed conversation asks for new run streams. Defaults to 1s. */
  readonly discoveryIntervalMs?: number
  /**
   * Called when a stream stops advancing, and when a record below the
   * checkpoint could not be read. A scorer that throws never arrives here — it
   * becomes a row saying so.
   */
  readonly onError?: (error: unknown, stream?: StreamId) => void
}

/**
 * Creates the scoring reader. It follows each conversation's streams and writes
 * one score row per scorer for every run that ends.
 *
 * @stable
 */
export function createScoringProjection(config: ScoringProjectionConfig): ScoringProjection {
  const reader = config.reader ?? DEFAULT_SCORING_READER
  const scorers = config.scorers ?? DEFAULT_SCORERS
  return createProjection<ScoreRecord>({
    driver: config.driver,
    hub: config.hub,
    store: config.store,
    reader,
    endsStream: endsRun,
    openStream: (start) => createScoringFold(start, { reader, scorers }),
    ...(config.discoveryIntervalMs === undefined
      ? {}
      : { discoveryIntervalMs: config.discoveryIntervalMs }),
    ...(config.onError === undefined ? {} : { onError: config.onError }),
  })
}
