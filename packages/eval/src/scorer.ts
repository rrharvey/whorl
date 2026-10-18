/**
 * What a scorer is, and what it gets to look at.
 *
 * A scorer is a pure function of one finished run. Synchronous, because
 * everything asynchronous a scorer might want — a judge, a fetch, a database —
 * is either a sub-run or a dependency on the world, and a projection fold can
 * have neither. Model-graded scoring is a sub-run with its own log and its own
 * bill, and it arrives when there is something to launch it with.
 *
 * The summary a scorer reads holds no content. No message text, no tool
 * arguments, no tool results, no system prompt. That is not an oversight: it is
 * the same rule the metrics fold follows, and it is why a scorer needs no tag
 * policy and no blob reads to run. Content checks on the final output are a
 * real category the harness doc names, and they need the conversation stream,
 * `ContentPart` resolution, and a declared tag policy. They are not here yet.
 *
 * The summary does grow with the length of the run, in `toolCalls`. That is
 * what a trajectory metric is — a scorer that counts redundant searches has to
 * see the searches — and the step ceiling bounds it.
 */

import type {
  ConversationId,
  PrincipalId,
  RunId,
  TenantId,
  ToolCallId,
  TraceId,
} from '@rrharvey/whorl-events'
import type {
  CacheBreakpoint,
  ContextIntegrity,
  PlacementPolicy,
  ProposalHookVersion,
  RestatementSteps,
  RunKind,
  SamplingParams,
  SlotBlockPosition,
  StopReason,
  ToolChoice,
} from '@rrharvey/whorl-run'

/** One tool call the run made, stripped of its arguments and its result. */
export interface ToolCallSummary {
  readonly toolCallId: ToolCallId
  /**
   * From `tool.call.requested`. A denial carries no name of its own, so this is
   * the one join the fold does — and it is why a denied call whose request fell
   * outside the read window has no name rather than a guessed one.
   */
  readonly name?: string
  /** `denied` means the framework refused. `failed` means the tool broke. */
  readonly outcome: 'completed' | 'failed' | 'denied'
  /** The tool answered "no". Still a completion. */
  readonly isError?: boolean
  readonly durationMs?: number
  readonly fulfilledBy?: 'tool' | 'client' | 'system'
  /** Set when the result was replayed from a recording. Absent on a live call. */
  readonly matchTier?: string
  readonly failureCode?: string
}

/** Token counts added up over the run's responses. Zero where nothing was reported. */
export interface SummaryUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/**
 * The recipe fields off the run's last `context.assembled`.
 *
 * The last one rather than every one, because a recipe check asks "was this run
 * configured the way the experiment declared", and the answer that matters is
 * the one that was still in force at the end. The restated values —
 * `systemPrompt`, `tools`, `slots` — are not here, being content.
 */
export interface RecipeSummary {
  readonly model: string
  readonly providerId: string
  /**
   * Temperature, top-p, the output ceiling, the stop sequences, the effort
   * level. Every one of them changes the bytes sent, so two runs that disagree
   * here did not make the same request — and without this a variant that moved
   * only the temperature looks identically configured to a recipe check.
   */
  readonly sampling: SamplingParams
  /**
   * What the last step allowed the model to do with the tools. It changes the
   * bytes sent, so two runs that disagree here did not make the same request.
   * Absent when the step set none, and on a record written before the field
   * existed.
   */
  readonly toolChoice?: ToolChoice
  /**
   * How often each restated field is stated in full on a step where it did not
   * change. Past the cadence this changes what is in the payload, so it is
   * configuration and not bookkeeping.
   */
  readonly restatementSteps: RestatementSteps
  /**
   * Which pre-assembly hooks ran, and what they emitted. Absent when the record
   * named none, which covers both a run that declares no hooks and a record
   * written before the field existed.
   */
  readonly proposalHookVersions?: readonly ProposalHookVersion[]
  readonly assemblyPolicyId: string
  readonly assemblyPolicyVersion: number
  readonly systemPromptVersion?: string
  readonly reducerVersion: string
  readonly rendererVersion: string
  readonly budgetEstimatorVersion: string
  readonly placementPolicy: PlacementPolicy
  /**
   * Where the slot block went: after the transcript, or in front of it. Moving
   * it moves bytes, so two runs that disagree here did not send the same
   * request. Absent when the record was written by a policy with no such
   * setting.
   */
  readonly slotBlockPosition?: SlotBlockPosition
  readonly toolSchemaVersions: readonly string[]
  readonly resolverVersions: readonly string[]
  /**
   * `id@version` for every member renderer a slot used — host code that turns
   * one slot member into the text the model sees.
   *
   * Absent when the record carried none, which covers both a run where no slot
   * declares a renderer and a record written before the field existed. This
   * keeps what the record said rather than reading either as an empty list.
   */
  readonly memberRendererVersions?: readonly string[]
  readonly slotOrderingVersions: readonly string[]
  readonly includeDate: boolean
  readonly includeInterrupted: boolean
  readonly rngSeed?: string
  /**
   * Where the policy ended the cacheable front of the payload. A request with
   * the cut in a different place is a different request. Absent when there was
   * nothing stable to cache.
   */
  readonly cacheBreakpoint?: CacheBreakpoint
  readonly contextIntegrity: ContextIntegrity
}

/** One finished run, as everything in this package sees it. */
export interface RunSummary {
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
  readonly runId: RunId
  readonly parentRunId?: RunId
  readonly traceId: TraceId
  readonly principal: PrincipalId
  readonly runKind: RunKind

  readonly outcome: 'completed' | 'failed' | 'cancelled'
  readonly failureCode?: string
  readonly startedAt?: number
  readonly endedAt: number
  /** Absent when `run.started` fell outside the read window. */
  readonly durationMs?: number

  /** Steps that closed, either way. A step still open when the run ended is in neither count. */
  readonly steps: number
  readonly failedSteps: number
  /** From `run.completed`, which states it. Absent on a failure or a cancellation. */
  readonly statedStepCount?: number
  readonly modelCalls: number
  readonly failedModelCalls: number
  /** How many times the run suspended waiting on a client-side call. */
  readonly pauses: number

  readonly stopReasons: readonly StopReason[]
  readonly usage: SummaryUsage
  /** False when no response reported usage, so a zero total is not read as free. */
  readonly usageReported: boolean

  readonly toolCalls: readonly ToolCallSummary[]
  /** Everything assembly did that the transcript does not imply, summed over the steps. */
  readonly deviations: number
  readonly recipe?: RecipeSummary
}

/** What a scorer says about a run. */
export interface ScoreResult {
  readonly value: number
  /** Omit unless this scorer makes a pass/fail claim. A number alone makes none. */
  readonly passed?: boolean
}

export interface Scorer {
  /** Stable, and namespaced by whoever wrote it. Reports pin this with the version. */
  readonly id: string
  /**
   * Moves whenever the same run would come out as a different number. Scores
   * from two versions stand side by side and are never compared.
   */
  readonly version: number
  /** Undefined when this scorer has nothing to say about this run. No row is written. */
  score(run: RunSummary): ScoreResult | undefined
}
