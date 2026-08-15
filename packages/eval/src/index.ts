/**
 * The eval harness, as far as it goes: score runs the log already recorded.
 *
 * The harness is one reader and one writer of things that already exist, not a
 * subsystem. A scorer is a projection over a durable log, the same kind of
 * thing audit is.
 *
 * Three things are here. Scoring, which reads a run the log already recorded
 * and writes a row per scorer. Replay: the fixtures read out of a recorded run,
 * the matcher that picks which recorded call answers a live one, the shim the
 * loop consults instead of running a tool, and the driver that copies the
 * recorded transcript into a conversation of its own and runs a fresh turn over
 * it. A replayed run is a run, with its own stream and its own events, so
 * nothing downstream has to learn a new shape. And divergence taint, which
 * compares a replay to its recording afterwards and says where the two parted.
 *
 * Not here yet: datasets and experiments on top of it.
 */

export { loadFixtures, type Fixture, type FixtureOutcome, type FixtureSet } from './fixtures.js'

export {
  createFixturePool,
  REPLAY_TIERS,
  type FixtureMatch,
  type FixturePool,
  type ReplayTier,
} from './match.js'

export { createReplayFulfiller, type ReplayFulfillerOptions } from './fulfiller.js'

export {
  replayRun,
  ReplayError,
  type ReplayRequest,
  type ReplayResult,
  type RunAddress,
} from './replay.js'

export { taintOf, TAINT_VERSION, type RunTaint, type StepTaint, type TaintCause } from './taint.js'

export { createScoringFold, recordId, type ScoringFoldOptions } from './fold.js'

export {
  createScoringProjection,
  DEFAULT_SCORING_READER,
  type ScoringProjection,
  type ScoringProjectionConfig,
} from './projection.js'

export { SUMMARY_VERSION, type ScoreOutcome, type ScoreRecord } from './record.js'

export type {
  RecipeSummary,
  RunSummary,
  ScoreResult,
  Scorer,
  SummaryUsage,
  ToolCallSummary,
} from './scorer.js'

export {
  contextDeviations,
  DEFAULT_SCORERS,
  recipeMatches,
  runCompleted,
  stepCount,
  tokensUsed,
  toolCalled,
  toolFailures,
  toolSucceeded,
} from './scorers.js'

export {
  MemoryEvalStore,
  summarize,
  type EvalStore,
  type ScoreBatch,
  type ScoreQuery,
  type ScoreSummary,
} from './store.js'
