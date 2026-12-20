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
 * And datasets: the case shape, a store to hold cases and version a dataset's
 * membership, capture that promotes one recorded exchange into a case with its
 * own copy of everything it needs, a sampling rule for doing that in bulk, and
 * the case-driven replay that can run a prompt a bare replay refuses because it
 * has the slot members to seed. And the sweep that carries a deletion of the
 * source into the copies, tombstoning every case whose asserted basis does not
 * outlive it — by reading the log rather than by registering with it, so a
 * dataset can never hold up an erasure.
 *
 * And experiments: a variant as a declared change to the configuration in the
 * same terms the recipe records, an experiment declaration that names a
 * dataset, a baseline, its variants and what it may spend, and a store to
 * version and hold those. Then the runner that walks one — a dataset times
 * variants times trials, one replay at a time, stopping at the declared spend
 * ceiling and giving up on a variant whose first runs all fail — and the query
 * that reads back what it produced as distributions rather than as a verdict.
 *
 * @packageDocumentation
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

export { readsToolContent } from './scorer.js'

export type {
  AnyScorer,
  RecipeSummary,
  RunSummary,
  ScoreResult,
  Scorer,
  SummaryUsage,
  ToolCallContent,
  ToolCallSummary,
  ToolContent,
  ToolContentMetadata,
  ToolContentPolicy,
  ToolContentScorer,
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

export type {
  CaseContent,
  CaseId,
  CaseMessage,
  CaseProvenance,
  CaseReference,
  CaseTerminal,
  CaseTombstone,
  DatasetId,
  EvalCase,
  RetentionBasis,
  TombstoneReason,
} from './case.js'

export {
  MemoryDatasetStore,
  type AddCaseOutcome,
  type Dataset,
  type DatasetInput,
  type DatasetMember,
  type DatasetStore,
} from './dataset-store.js'

export {
  captureCase,
  type CaptureOutcome,
  type CaptureRefusal,
  type CaptureRequest,
} from './capture.js'

export {
  checkSeedable,
  replayCase,
  type ReplayCaseRequest,
  type ReplayCaseResult,
} from './replay-case.js'

export {
  sweepErasedSources,
  type ErasedSource,
  type ErasureSweep,
  type ErasureSweepRequest,
  type SourceState,
  type SweptCase,
} from './erasure.js'

export {
  listRecordedRuns,
  outcomeOf,
  selectForCapture,
  type RecordedRun,
  type RunOutcome,
  type SamplingRule,
} from './sample.js'

export {
  applyVariant,
  BASELINE_VARIANT_ID,
  checkSpecsAgainstTools,
  VariantError,
  type AssemblyConfigDelta,
  type Variant,
  type VariantCatalog,
  type VariantConfig,
  type VariantDelta,
} from './variant.js'

export {
  configFor,
  DEFAULT_FAIL_FAST_AFTER,
  DEFAULT_TRIALS,
  ExperimentError,
  variantsOf,
  type ExperimentDeclaration,
  type ExperimentId,
  type ExperimentInput,
  type SpendCeiling,
} from './experiment.js'

export {
  checkExperiment,
  checkVariantDelta,
  parseExperiment,
  parseVariant,
  parseVariantDelta,
} from './experiment-parse.js'

export {
  MemoryExperimentStore,
  resolveExperiment,
  wrongTenant,
  type ExperimentStore,
} from './experiment-store.js'

export {
  MemoryExecutionStore,
  type ExecutionSpend,
  type ExecutionState,
  type ExecutionStore,
  type ExperimentExecution,
  type SkippedCase,
  type TrialAddress,
  type TrialRecord,
  type VariantOutcome,
  type VariantState,
} from './execution.js'

export {
  runExperiment,
  type ExperimentRunRequest,
  type HostSpendAnswer,
  type HostSpendQuestion,
  type SpendReader,
  type SpendTotals,
  type WaitingProjection,
} from './runner.js'

export {
  distributionsOf,
  type CaseDistribution,
  type DistributionQuery,
  type VariantDistribution,
} from './distribution.js'
