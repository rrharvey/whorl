/**
 * The eval harness, as far as it goes: score runs the log already recorded.
 *
 * The harness is one reader and one writer of things that already exist, not a
 * subsystem. A scorer is a projection over a durable log, the same kind of
 * thing audit is. That is all that is here today — mode 0, observational
 * scoring, with no execution at all.
 *
 * The two modes above it replay a recorded run under a changed configuration,
 * which needs an execution shim answering tool calls from fixtures, and then
 * datasets and experiments on top of that. A replayed run is a run, with its own
 * stream and its own events, so nothing downstream has to learn a new shape when
 * they arrive.
 */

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
