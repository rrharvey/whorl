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
 * two seams; `@rrharvey/whorl-anthropic` is one implementation of them.
 *
 * @packageDocumentation
 */

// Closing model requests whose process died before the answer came back, so
// the spend they may have cost reaches the metrics projection.
export {
  abandonRequest,
  findAbandonedRequests,
  openRequest,
  recoverAbandonedRequests,
  REQUEST_ABANDONED,
  type AbandonedRequest,
  type AbandonedRequestQuery,
  type AbandonRequestOptions,
  type RecoverRequest,
} from './abandon.js'

export {
  compactRange,
  resolveActiveSubstitutions,
  type CompactionOutcome,
  type CompactionRangeRequest,
} from './compaction.js'

export { inlineText, renderedHash, sha256, utf8Bytes } from './content.js'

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
  type AttemptedSlotMember,
  type CacheBreakpoint,
  type CaseSourcedEval,
  type ContextAssembled,
  type ContextAssembledPayload,
  type ContextCompacted,
  type ContextCompactedPayload,
  type ContextIntegrity,
  type ContextStateAppended,
  type ContextStateAppendedPayload,
  type ContextStateDenied,
  type ContextStateDeniedPayload,
  type Deviation,
  type DroppedToolCallDeviation,
  type DurableRunEvent,
  type DurableRunEventType,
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
  type RunPausedPayload,
  type RunSourcedEval,
  type RunStarted,
  type RunStartedPayload,
  type RunStatusChanged,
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
  type ToolCallExpired,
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

export {
  createProposalEmitter,
  NO_HOOKS,
  proposalHookRegistry,
  type ProposalEmitter,
  type ProposalEmitterOptions,
  type ProposalHook,
  type ProposalHookContext,
  type ProposalHookInvocation,
  type ProposalHookRegistry,
} from './hook.js'

export { endsRun } from './events.js'

export {
  ModelStreamError,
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
  AssemblyError,
  CHARS_4,
  MAX_STEPS,
  resolveConfig,
  RESTATEMENT_STEPS,
  TOOL_CONCURRENCY,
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

export {
  DEFAULT_POLICY,
  DEFAULT_POLICY_ID,
  DEFAULT_POLICY_VERSION,
  FRAMEWORK_REDUCER_VERSION,
  keptNodes,
  secretTombstone,
  slotMemberText,
  systemPromptHash,
  systemRegion,
  type SystemRegionInput,
  toolsHash,
  UNANSWERED_TOOL_RESULT,
} from './default.js'

export { evict, evictionTarget, groupBlocks, type EvictionResult, type Group } from './evict.js'

export {
  CONVERSATION_DELETED,
  OTHER_AGENT,
  runTurn,
  servesConversation,
  type AgentRunConfig,
  type TurnFailed,
  type TurnRequest,
  type TurnResult,
  type TurnSucceeded,
  type TurnSuspended,
} from './loop.js'

export { readStream } from './read.js'

export {
  DEFAULT_MAX_RETRIES,
  GUARDRAIL_FAILED,
  resolveGuardrails,
  type Guardrail,
  type GuardrailFallback,
  type GuardrailInput,
  type GuardrailRetry,
  type GuardrailSource,
  type GuardrailVerdict,
} from './guardrail.js'

export { appendGuardrailNotes, guardrailNoteText, type GuardrailNote } from './guardrail-note.js'

// Finding suspended calls nobody answered, and giving up on them. Two halves
// on purpose: the search only reads, so it is safe from anywhere, and the write
// goes through a conversation writer the caller already holds rather than
// opening one and taking over from whoever has it.
export {
  expireSuspension,
  expiryMessage,
  findExpiredSuspensions,
  isExpired,
  measureSuspension,
  SUSPENSION_EXPIRED,
  type ExpiredSuspensionQuery,
  type ExpireRequest,
  type SuspensionWait,
} from './expire.js'

export { NO_RESOLVERS, resolverRegistry, type Resolver, type ResolverRegistry } from './resolver.js'

// `SlotMemberDrift` rides along because `ResolvedSlotMember.drift` is typed as
// one, and drift is meant to be read rather than only carried.
export {
  resolveTurnSlots,
  type ResolvedSlot,
  type ResolvedSlotMember,
  type SlotBudgetEviction,
  type SlotMemberDrift,
} from './slot-assembly.js'

export {
  appendSlotOperation,
  appendSlotOperationToRun,
  type AppendSlotOperationResult,
} from './state-writer.js'

export { foldConversationSlotState, foldRunSlotState } from './state-reader.js'

export {
  reconcile,
  reconcileRun,
  type DanglingCall,
  type Reconciliation,
  type RunState,
} from './resume.js'

export { resumeTurn, type ResumeTurnRequest } from './resume-turn.js'

export {
  openRun,
  RunWriter,
  type DeltaKind,
  type DurableStageType,
  type RunPayload,
  type RunWriterOptions,
  type Staged,
  type StageRefs,
  type TransientSink,
} from './writer.js'

export { unknownPart } from './render.js'

export {
  dataNotice,
  escapeDataTags,
  HOST_DATA_TAG,
  markData,
  UNTRUSTED_DATA_TAG,
  type DataNoticeKinds,
} from './data-marking.js'

export {
  checkSkillTools,
  escapeSkillTags,
  keptSkillLoads,
  LOAD_SKILL_TOOL,
  markSkill,
  READ_SKILL_FILE_TOOL,
  SKILL_CATALOG_TAG,
  SKILL_TAG,
  skillCatalog,
  skillHeldTools,
  skillOpening,
  skillsHash,
  type SkillCatalogEntry,
  type SkillPathMessage,
} from './skills.js'

export type {
  Block,
  BlockRole,
  Effort,
  OfferedTool,
  ProviderRequest,
  RenderInput,
  RenderedData,
  RenderedPart,
  RenderedText,
  RenderedToolCall,
  RenderedToolResult,
  Renderer,
  SamplingParams,
  ToolChoice,
} from './render.js'

export type { StepContext, StepSettings, StepSettingsFunction } from './step-settings.js'

export { readStatement } from './statement.js'
