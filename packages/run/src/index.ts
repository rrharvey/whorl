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
 */

export { inlineText, renderedHash, sha256, utf8Bytes } from './content.js'

export {
  CONTEXT_ASSEMBLED,
  MODEL_OUTPUT_DELTA,
  MODEL_REASONING_DELTA,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_EVENT_VERSIONS,
  RUN_FAILED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  type ContextAssembled,
  type ContextAssembledPayload,
  type ContextIntegrity,
  type Deviation,
  type DroppedToolCallDeviation,
  type DurableRunEvent,
  type DurableRunEventType,
  type EvalProvenance,
  type EvictedDeviation,
  type Failure,
  type ModelDeltaPayload,
  type ModelOutputDelta,
  type ModelReasoningDelta,
  type ModelRequestStarted,
  type ModelRequestStartedPayload,
  type ModelResponseCompleted,
  type ModelResponseCompletedPayload,
  type ModelResponseFailed,
  type ModelResponseFailedPayload,
  type PlacementPolicy,
  type RecordedDeviation,
  type RunCancelled,
  type RunCancelledPayload,
  type RunCompleted,
  type RunCompletedPayload,
  type RunEvent,
  type RunEventType,
  type RunFailed,
  type RunKind,
  type RunStarted,
  type RunStartedPayload,
  type StepCompleted,
  type StepFailed,
  type StepFailedPayload,
  type StepStarted,
  type StepStartedPayload,
  type Substitution,
  type SynthesizedToolCallDeviation,
  type TransientRunEvent,
  type TransientRunEventType,
} from './events.js'

export {
  ModelStreamError,
  type ModelAdapter,
  type ModelDelta,
  type ModelResponse,
  type ModelUsage,
  type NormalizedUsage,
  type PartialResponse,
  type SendOptions,
  type StopReason,
} from './model.js'

export {
  AssemblyError,
  CHARS_4,
  resolveConfig,
  type AssemblyConfig,
  type AssemblyInput,
  type AssemblyPolicy,
  type Decision,
  type Estimator,
  type PolicyRecipe,
  type ResolvedConfig,
  type SystemPrompt,
} from './policy.js'

export {
  DEFAULT_POLICY,
  DEFAULT_POLICY_ID,
  DEFAULT_POLICY_VERSION,
  FRAMEWORK_REDUCER_VERSION,
  secretTombstone,
  SLOT_RESTATEMENT_STEPS,
} from './default.js'

export { evict, evictionTarget, groupBlocks, type EvictionResult, type Group } from './evict.js'

export {
  runTurn,
  type TurnFailed,
  type TurnRequest,
  type TurnResult,
  type TurnSucceeded,
} from './loop.js'

export { readStream } from './read.js'

export {
  openRun,
  RunWriter,
  type DurableStageType,
  type RunPayload,
  type RunWriterOptions,
  type Staged,
  type StageRefs,
  type TransientSink,
} from './writer.js'

export type {
  Block,
  BlockRole,
  Effort,
  ProviderRequest,
  RenderInput,
  RenderedPart,
  RenderedText,
  Renderer,
  SamplingParams,
} from './render.js'
