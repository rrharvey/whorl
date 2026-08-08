/**
 * The run-scoped events a turn writes.
 *
 * Every payload here is permanent. An event is never edited, so a field left
 * out now is a field no historical record will ever have, and a field named
 * badly now is a field named badly forever. That is why this file is bigger
 * than the loop that writes it.
 *
 * Run-scoped means `runId` is set, which is what puts these on the run's own
 * stream with its own `seq` space (see `packages/events/src/envelope.ts`). The
 * assistant message is not here: `message.appended` is conversation-scoped,
 * because a message outlives the run that produced it.
 */

import type {
  ContentHash,
  ContentPart,
  EventId,
  NodeId,
  RunScopedEvent,
  ToolCallId,
  TransientEvent,
} from '@rharvey/whorl-events'
import type { ModelUsage, StopReason } from './model.js'
import type { SamplingParams } from './render.js'

export const RUN_STARTED = 'run.started'
export const RUN_COMPLETED = 'run.completed'
export const RUN_FAILED = 'run.failed'
export const RUN_CANCELLED = 'run.cancelled'
export const STEP_STARTED = 'step.started'
export const STEP_COMPLETED = 'step.completed'
export const STEP_FAILED = 'step.failed'
export const CONTEXT_ASSEMBLED = 'context.assembled'
export const MODEL_REQUEST_STARTED = 'model.request.started'
export const MODEL_RESPONSE_COMPLETED = 'model.response.completed'
export const MODEL_RESPONSE_FAILED = 'model.response.failed'
export const MODEL_OUTPUT_DELTA = 'model.output.delta'
export const MODEL_REASONING_DELTA = 'model.reasoning.delta'

/**
 * What a `*.failed` payload carries, everywhere.
 *
 * No design doc fixes this shape, so it is fixed here and used unchanged by
 * `run.failed`, `step.failed`, and `model.response.failed`. One shape means a
 * diagnostics reader has one thing to render, and `retriable` is optional
 * because "we do not know" is a real answer and is not the same as "no".
 */
export interface Failure {
  /** Stable and machine-readable. `stale-head`, `over-hard-limit`, `unresolvable-ref`. */
  readonly code: string
  /** For a human. Never parsed. */
  readonly message: string
  readonly retriable?: boolean
}

/**
 * What kind of work this run is. The vocabulary grows; a reader that meets an
 * unknown kind keeps the run.
 *
 * Sub-agents get no kind of their own — a sub-agent is a `run.started` with
 * `parentRunId` set, which the taxonomy settles.
 */
export type RunKind = 'conversation' | 'eval'

/** Where an eval run came from. `eval-harness.md` owns these fields. */
export interface EvalProvenance {
  readonly sourceCaseRef: string
  readonly experimentRef?: string
  readonly variantId?: string
  readonly trialIndex?: number
}

export interface RunStartedPayload {
  readonly runKind: RunKind
  /** The taxonomy calls this a block, so it nests rather than spreading four fields. */
  readonly eval?: EvalProvenance
}

export type RunStarted = RunScopedEvent<typeof RUN_STARTED, RunStartedPayload>

export interface RunCompletedPayload {
  /** How many steps ran. Countable from the stream, stated so audit needs no join. */
  readonly stepCount: number
}

export type RunCompleted = RunScopedEvent<typeof RUN_COMPLETED, RunCompletedPayload>
export type RunFailed = RunScopedEvent<typeof RUN_FAILED, Failure>

/**
 * Cancelled part-way. Carries the partial output, because the transient channel
 * that streamed it is allowed to have dropped every delta.
 */
export interface RunCancelledPayload {
  readonly parts: readonly ContentPart[]
  readonly deltaCount: number
}

export type RunCancelled = RunScopedEvent<typeof RUN_CANCELLED, RunCancelledPayload>

export interface StepStartedPayload {
  /** 0-based within the run. */
  readonly stepIndex: number
}

export type StepStarted = RunScopedEvent<typeof STEP_STARTED, StepStartedPayload>
export type StepCompleted = RunScopedEvent<typeof STEP_COMPLETED, StepStartedPayload>

export interface StepFailedPayload extends Failure {
  readonly stepIndex: number
}

export type StepFailed = RunScopedEvent<typeof STEP_FAILED, StepFailedPayload>

/** A summary that stood in for a range of the transcript. Nothing writes one until compaction. */
export interface Substitution {
  readonly fromNodeId: NodeId
  readonly toNodeId: NodeId
  readonly summaryNodeId: NodeId
}

/**
 * The three deviation payloads, written as type aliases rather than interfaces
 * on purpose: only an alias picks up an implicit index signature, and that is
 * what lets one of these be passed where a {@link RecordedDeviation} is wanted.
 */
export type EvictedDeviation = {
  readonly kind: 'evicted'
  readonly nodeIds: readonly NodeId[]
  readonly estimatedTokens: number
}

export type SynthesizedToolCallDeviation = {
  readonly kind: 'unpaired-tool-call:synthesized'
  readonly toolCallId: ToolCallId
  readonly result: string
}

export type DroppedToolCallDeviation = {
  readonly kind: 'unpaired-tool-call:dropped'
  readonly toolCallId: ToolCallId
  readonly nodeIds: readonly NodeId[]
}

/** The kinds this build writes. The field is open, so this is not the whole vocabulary. */
export type Deviation = EvictedDeviation | SynthesizedToolCallDeviation | DroppedToolCallDeviation

/**
 * A deviation as it comes back off the log, where the kind may be one this
 * build has never heard of and the fields beside it are whatever a newer
 * producer wrote.
 *
 * The taxonomy's rule is to keep it. A reconstructor that meets an unknown kind
 * reports "inputs unavailable" rather than re-deciding the question the
 * recorded deviation already answered.
 */
export type RecordedDeviation = {
  readonly kind: string
  readonly [field: string]: unknown
}

export type PlacementPolicy = 'substitute' | 'supersede'
export type ContextIntegrity = 'reconstructible' | 'snapshot-only'

/**
 * The recipe: everything whose output entered the payload, and nothing that
 * would let a reader skip re-deriving it.
 *
 * The payload itself is deliberately absent. `renderedHash` is the proof, which
 * is what lets this event stay small enough to write on every step.
 */
export interface ContextAssembledPayload {
  /** The leaf. Walk `parentNodeId` to recover the path. */
  readonly headNodeId: NodeId
  readonly substitutions: readonly Substitution[]
  readonly deviations: readonly Deviation[]
  /** Active slot members. Empty until slots exist. */
  readonly slots: readonly never[]
  readonly model: string
  readonly providerId: string
  readonly systemPromptVersion?: string
  readonly sampling: SamplingParams
  readonly assemblyPolicyId: string
  readonly assemblyPolicyVersion: number
  readonly reducerVersion: string
  readonly rendererVersion: string
  readonly resolverVersions: readonly string[]
  /** Required whenever budgeting is size-based, which it always is here. */
  readonly budgetEstimatorVersion: string
  readonly placementPolicy: PlacementPolicy
  readonly slotOrderingVersions: readonly string[]
  readonly slotRestatementSteps: number
  /** The only entropy assembly may read. Absent when the policy samples nothing. */
  readonly rngSeed?: string
  /**
   * The clock value assembly used. If the date reaches the prompt in any form
   * it comes from here — reading the wall clock inside assembly would make the
   * payload unreconstructible with nothing to show for it.
   */
  readonly assembledAt: number
  readonly renderedHash: ContentHash
  readonly contextIntegrity: ContextIntegrity
}

export type ContextAssembled = RunScopedEvent<typeof CONTEXT_ASSEMBLED, ContextAssembledPayload>

/**
 * The request left. This event's `id` is the `anchorId` every delta of the
 * response carries.
 */
export interface ModelRequestStartedPayload {
  readonly providerId: string
  readonly model: string
  /**
   * Byte length of the exact payload sent, which is the figure the hard limit
   * was checked against. `context.assembled.renderedHash` covers those bytes;
   * this says how many there were.
   */
  readonly renderedBytes: number
}

export type ModelRequestStarted = RunScopedEvent<
  typeof MODEL_REQUEST_STARTED,
  ModelRequestStartedPayload
>

/**
 * Timing and usage for one response, never cumulative.
 *
 * The output itself is not here. It rides `message.appended`, and writing it
 * twice would double the cost of every turn to say the same thing.
 *
 * `firstTokenAt` is measured by the adapter and recorded here because the only
 * other witness to it is the transient channel, which is allowed to drop
 * everything.
 */
export interface ModelResponseCompletedPayload {
  readonly stopReason: StopReason
  readonly usage: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  readonly deltaCount: number
}

export type ModelResponseCompleted = RunScopedEvent<
  typeof MODEL_RESPONSE_COMPLETED,
  ModelResponseCompletedPayload
>

/**
 * The stream broke. Carries the partial output, unlike its completed sibling.
 *
 * The asymmetry is the point. On success the output is a message, so the event
 * points at it. On failure there may be no message — a stale head loses the
 * race — and this event is then the only record that any of it existed.
 */
export interface ModelResponseFailedPayload extends Failure {
  readonly parts: readonly ContentPart[]
  readonly deltaCount: number
  readonly usage?: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
}

export type ModelResponseFailed = RunScopedEvent<
  typeof MODEL_RESPONSE_FAILED,
  ModelResponseFailedPayload
>

/**
 * One piece of streamed output. Never durable, never sequenced.
 *
 * `deltaIndex` is one counter per `anchorId`, shared by output and reasoning,
 * so a consumer can order a reasoning delta against the text delta beside it.
 */
export interface ModelDeltaPayload {
  /** The `model.request.started` event's `id`. */
  readonly anchorId: EventId
  /** 0-based per anchor, gap-free as emitted. A gap is coalescing or a drop, and both are legal. */
  readonly deltaIndex: number
  readonly text: string
}

export type ModelOutputDelta = TransientEvent<typeof MODEL_OUTPUT_DELTA, ModelDeltaPayload>
export type ModelReasoningDelta = TransientEvent<typeof MODEL_REASONING_DELTA, ModelDeltaPayload>

export type DurableRunEvent =
  | RunStarted
  | RunCompleted
  | RunFailed
  | RunCancelled
  | StepStarted
  | StepCompleted
  | StepFailed
  | ContextAssembled
  | ModelRequestStarted
  | ModelResponseCompleted
  | ModelResponseFailed

export type TransientRunEvent = ModelOutputDelta | ModelReasoningDelta

export type RunEvent = DurableRunEvent | TransientRunEvent

export type DurableRunEventType = DurableRunEvent['type']
export type TransientRunEventType = TransientRunEvent['type']
export type RunEventType = RunEvent['type']

/**
 * The `v` each type writes: its payload's schema version, not the envelope's
 * and not the stream's. Each one bumps on its own, which is why this is a table
 * rather than a single number.
 */
export const RUN_EVENT_VERSIONS: Record<RunEventType, number> = {
  [RUN_STARTED]: 1,
  [RUN_COMPLETED]: 1,
  [RUN_FAILED]: 1,
  [RUN_CANCELLED]: 1,
  [STEP_STARTED]: 1,
  [STEP_COMPLETED]: 1,
  [STEP_FAILED]: 1,
  [CONTEXT_ASSEMBLED]: 1,
  [MODEL_REQUEST_STARTED]: 1,
  [MODEL_RESPONSE_COMPLETED]: 1,
  [MODEL_RESPONSE_FAILED]: 1,
  [MODEL_OUTPUT_DELTA]: 1,
  [MODEL_REASONING_DELTA]: 1,
}
