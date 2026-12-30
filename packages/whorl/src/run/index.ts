/**
 * The run: what happens between a user's message and the model's answer.
 *
 * A turn writes to two streams. Run-scoped events — the run, its steps, the
 * context it assembled, the request it sent — go on the run's own stream, where
 * they batch and cost one fsync at the end. The assistant's message goes on the
 * conversation stream, where it syncs on its own because a message the user has
 * already read is not allowed to be missing after a crash.
 *
 * Nothing here knows what a provider is. `ModelAdapter` and `Renderer` are the
 * two seams; `@rharvey/whorl-anthropic` is one implementation of them.
 *
 * @packageDocumentation
 */

// Recovering the runs a crash left open: closing the requests they left out,
// so their spend reaches the metrics projection, and ending each run or
// carrying it on.
export { type AbandonedRequest } from './abandon.js'
export {
  PROCESS_ENDED,
  recoverRuns,
  type CarryOn,
  type RecoveredRun,
  type RecoverRunsRequest,
  type UnknownOutcomeAnswer,
  type UnknownOutcomeHandler,
} from './recover.js'

export { type CompactionOutcome, type CompactionRangeRequest } from './compaction.js'

export { inlineText, renderedHash } from './content.js'
export type { FileInput } from './media.js'

export {
  CONTEXT_ASSEMBLED,
  CONTEXT_COMPACTED,
  CONTEXT_COMPACTED_VERSION,
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_APPENDED_VERSION,
  CONTEXT_STATE_DENIED,
  CONTEXT_STATE_DENIED_VERSION,
  hasValue,
  isStated,
  MODEL_OUTPUT_DELTA,
  MODEL_REASONING_DELTA,
  MODEL_REQUEST_ABANDONED,
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  GUARDRAIL_EVALUATED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_EVENT_VERSIONS,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_PROGRESS,
  RUN_RECOVERED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  RUN_STATUS_CHANGED_VERSION,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_ARGUMENTS_DELTA,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_EXPIRED_VERSION,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type CacheBreakpoint,
  type CaseSourcedEval,
  type ContextAssembled,
  type ContextAssembledPayload,
  type ContextCompacted,
  type ContextCompactedPayload,
  type ContextIntegrity,
  type ContextStateAppendedPayload,
  type ContextStateDeniedPayload,
  type Deviation,
  type DroppedToolCallDeviation,
  type DurableRunEvent,
  type EvalProvenance,
  type EvictedDeviation,
  type Failure,
  type FixtureProvenance,
  type ModelDeltaPayload,
  type ModelOutputDelta,
  type ModelReasoningDelta,
  type ModelRequestAbandoned,
  type ModelRequestAbandonedPayload,
  type ModelRequestRetried,
  type ModelRequestRetriedPayload,
  type ModelRequestStarted,
  type ModelRequestStartedPayload,
  type ModelResponseCompleted,
  type ModelResponseCompletedPayload,
  type GuardrailEvaluated,
  type GuardrailEvaluatedPayload,
  type GuardrailRetryOutcome,
  type ModelResponseFailed,
  type ModelResponseFailedPayload,
  type PlacementPolicy,
  type ProposalHookSkippedDeviation,
  type ProposalHookVersion,
  type RecordedDeviation,
  type RecordedSlotMember,
  type RenderedSlot,
  type RenderedSlotMember,
  type Restated,
  type RestatedBlob,
  type RestatedPointer,
  type RestatedValue,
  type RestatementSteps,
  type RunCancelled,
  type RunCancelledPayload,
  type RunCompleted,
  type RunCompletedPayload,
  type RunEvent,
  type RunEventType,
  type RunFailed,
  type RunKind,
  type RunPaused,
  type PauseReason,
  type RunPausedPayload,
  type RunProgress,
  type RunProgressPayload,
  type RecoveredCall,
  type RecoveredCallAction,
  type RunRecovered,
  type RunRecoveredPayload,
  type RunSourcedEval,
  type RunStarted,
  type RunStartedPayload,
  type RunStatusChangedPayload,
  type SlotBlockPosition,
  type SlotBudgetEvictedDeviation,
  type KeptThroughCompactionDeviation,
  type SlotMemberDriftedDeviation,
  type StepCompleted,
  type StepFailed,
  type StepFailedPayload,
  type StepStarted,
  type StepStartedPayload,
  type FulfilledBy,
  type Substitution,
  type SynthesizedToolCallDeviation,
  type ToolArgumentsDelta,
  type ToolCallBatch,
  type ToolCallAuthorized,
  type ToolCallAuthorizedPayload,
  type ToolCallCompleted,
  type ToolCallCompletedPayload,
  type ToolCallDenied,
  type ToolCallExpiredPayload,
  type ToolCallFailed,
  type ToolCallFailedPayload,
  type ToolCallRequested,
  type ToolCallRequestedPayload,
  type ToolCallStarted,
  type ToolCallStartedPayload,
  type TransientRunEvent,
  type TransientRunEventType,
} from './events.js'

// The replay seam. A run given a fulfiller answers every tool call from it and
// reaches no handler at all, which is what makes replaying a recorded run safe
// to do against a tool that changes the world.
export type { Fulfilment, FulfilmentRequest, ToolFulfiller } from './fulfil.js'

export { type ProposalHook, type ProposalHookContext, type ProposalHookRegistry } from './hook.js'

export {
  type ModelAdapter,
  type ModelDelta,
  type ModelProvider,
  type ModelResponse,
  type ModelRetryNotice,
  type ModelUsage,
  type NormalizedUsage,
  type PartialResponse,
  type SendOptions,
  type StopReason,
} from './model.js'

export {
  resolveConfig,
  type AssemblyConfig,
  type AssemblyInput,
  type AssemblyPolicy,
  type Decision,
  type Estimator,
  type PolicyRecipe,
  type PriorStatement,
  type PriorStatements,
  type ResolvedConfig,
  type SystemPrompt,
} from './policy.js'

export { DEFAULT_POLICY } from './default.js'

export {
  runTurn,
  type AgentRunConfig,
  type ToolCallDecision,
  type TurnFailed,
  type TurnRequest,
  type TurnResult,
  type TurnSucceeded,
  type TurnSuspended,
} from './loop.js'

export { readStream } from './read.js'

export {
  type Guardrail,
  type GuardrailFallback,
  type GuardrailInput,
  type GuardrailRetry,
  type GuardrailVerdict,
} from './guardrail.js'

export { type GuardrailNote } from './guardrail-note.js'

export { type Resolver, type ResolverContext, type ResolverRegistry } from './resolver.js'

// `SlotMemberDrift` rides along because `ResolvedSlotMember.drift` is typed as
// one, and drift is meant to be read rather than only carried.
export {
  type ResolvedSlot,
  type ResolvedSlotMember,
  type SlotBudgetEviction,
  type SlotMemberDrift,
} from './slot-assembly.js'

export { appendSlotOperation, type AppendSlotOperationResult } from './state-writer.js'

export { reconcile, type DanglingCall, type Reconciliation, type RunState } from './resume.js'

export { resumeTurn, type ResumeTurnRequest } from './resume-turn.js'

export {
  RunWriter,
  type DurableStageType,
  type RunPayload,
  type RunWriterOptions,
  type Staged,
  type StageRefs,
  type TransientSink,
} from './writer.js'

export { dataNotice, escapeDataTags, type DataNoticeKinds } from './data-marking.js'

export {
  UnknownSkillError,
  type CallableSkill,
  type CallableSkills,
  type SkillCatalogEntry,
} from './skills.js'

export type {
  Block,
  BlockRole,
  Effort,
  OfferedTool,
  ProviderRequest,
  RenderInput,
  RenderedData,
  RenderedMedia,
  RenderedPart,
  RenderedText,
  RenderedToolCall,
  RenderedToolResult,
  Renderer,
  ModelSettings,
  ToolChoice,
} from './render.js'

export type { ReplyOf, ReplySchema } from './reply.js'

export type { StepContext, StepSettings, StepSettingsFunction } from './step-settings.js'

export { readStatement } from './statement.js'
