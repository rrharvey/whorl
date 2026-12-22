/**
 * What a scorer is, and what it gets to look at.
 *
 * A scorer is a pure function of one finished run. Synchronous, because
 * everything asynchronous a scorer might want — a judge, a fetch, a database —
 * is either a sub-run or a dependency on the world, and a score has to come out
 * the same on every read. The one wait the log itself can answer, a blob a run
 * recorded, the fold does for the scorer before calling it. Model-graded scoring
 * is a sub-run with its own log and its own bill, and it arrives when there is
 * something to launch it with.
 *
 * The summary a scorer reads holds no content. No message text, no tool
 * arguments, no tool results, no system prompt. That is the same rule the metrics
 * fold follows, and it is why a plain {@link Scorer} needs no tag policy and no
 * blob reads to run.
 *
 * A tool can decide what a run did, and then the verdict that matters sits in the
 * tool's arguments or its result. A {@link ToolContentScorer} reads those. It
 * names the tools and the content tags it may read, and the fold hands it exactly
 * that as a second argument, with any blob already fetched. The scorer itself
 * stays synchronous and pure. The summary stays free of content for every scorer,
 * and nothing a scorer read is ever written to its row.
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
  ContentHash,
} from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type {
  CacheBreakpoint,
  ContextIntegrity,
  PlacementPolicy,
  ProposalHookVersion,
  RestatementSteps,
  RunKind,
  ModelSettings,
  SlotBlockPosition,
  StopReason,
  ToolChoice,
} from '../run/index.js'

/**
 * One tool call the run made, stripped of its arguments and its result.
 *
 * @stable
 */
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

/**
 * Token counts added up over the run's responses. Zero where nothing was reported.
 *
 * @stable
 */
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
 * `systemPrompt`, `tools`, `slots` — are not here, being content. The prompt's
 * hash is, because it shows a changed prompt without showing the text.
 *
 * @stable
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
  readonly modelSettings: ModelSettings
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
  /**
   * The hash of the prompt's text. Two runs that disagree here had different
   * prompts, even when a hand-written version was never bumped. Absent when the
   * run had no system prompt.
   */
  readonly systemPromptHash?: ContentHash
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
  /**
   * Present only as `false`, on a step whose host turned off the notice that
   * tells the model how to read slot content and tool results. Two runs that
   * disagree here did not send the same system region.
   */
  readonly dataNotice?: false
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

/**
 * One finished run, as everything in this package sees it.
 *
 * @stable
 */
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
  /**
   * From `run.completed`: the tool call whose result ended the run with text
   * the host wrote, so no model step followed it. Absent when a model's answer
   * ended the run.
   */
  readonly endedBy?: ToolCallId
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

/**
 * What a scorer says about a run.
 *
 * @stable
 */
export interface ScoreResult {
  readonly value: number
  /** Omit unless this scorer makes a pass/fail claim. A number alone makes none. */
  readonly passed?: boolean
}

/**
 * A scorer with no content to read. It gets the summary and nothing else.
 *
 * @stable
 */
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

/**
 * The tools a scorer reads, and the content tags it may read them under.
 *
 * `revealTags` has no default, because what a scorer may see is the host's call
 * and a default would make it nobody's. A part is revealed when at least one of
 * its tags is in the list, the same rule the client stream applies. Untagged
 * content and a tag this list does not name both come out withheld. Tool
 * arguments and results carry `tool-io` when the framework writes them.
 *
 * @stable
 */
export interface ToolContentPolicy {
  /** Tool names. A call to any other tool never reaches the scorer. */
  readonly tools: readonly string[]
  readonly revealTags: readonly ContentTag[]
}

/**
 * What the record says about a part, whether or not the scorer gets to read it.
 *
 * @stable
 */
export interface ToolContentMetadata {
  readonly mediaType: string
  readonly bytes: number
  readonly hash: ContentHash
  readonly tags: readonly ContentTag[]
}

/**
 * One tool argument list or result, resolved under a policy.
 *
 * `withheld` means the policy said no, or the value is a secret that was thrown
 * away before the event was written. `unavailable` means the policy said yes and
 * the content could not be read. The blob is `missing` from the conversation, or
 * it is `unreadable`, meaning storage failed or the bytes are not UTF-8 text.
 *
 * A scorer has to decide what the last two mean for its claim. It can return
 * undefined to write no row, or throw to write a row saying it could not score.
 *
 * @stable
 */
export type ToolContent =
  | (ToolContentMetadata & { readonly state: 'revealed'; readonly text: string })
  | (ToolContentMetadata & { readonly state: 'withheld' })
  | (ToolContentMetadata & {
      readonly state: 'unavailable'
      readonly reason: 'missing' | 'unreadable'
    })

/**
 * One call to a tool a scorer declared, in the order the run requested them.
 *
 * @stable
 */
export interface ToolCallContent {
  /** Joins to {@link RunSummary.toolCalls}, which holds the timing and the failure code. */
  readonly toolCallId: ToolCallId
  readonly name: string
  /**
   * The summary's outcomes, plus `unfinished` for a call the run requested and
   * never closed. A run cancelled mid-call leaves one, and the summary does not
   * list it. Its arguments are still what the model asked for.
   */
  readonly outcome: ToolCallSummary['outcome'] | 'unfinished'
  /** The tool answered "no". Still a completion. */
  readonly isError?: boolean
  /** Absent when the request fell outside the read window. */
  readonly arguments?: ToolContent
  /** Only a completed call has one. */
  readonly result?: ToolContent
}

/**
 * A scorer that reads the arguments and results of the tools it names.
 *
 * @stable
 */
export interface ToolContentScorer {
  readonly id: string
  /**
   * Moves whenever the same run would come out as a different number. That
   * includes a change to {@link ToolContentScorer.toolContent}, since reading
   * different content can change the number.
   */
  readonly version: number
  readonly toolContent: ToolContentPolicy
  /**
   * Undefined when this scorer has nothing to say about this run. No row is
   * written. A throw writes a row carrying the error's type and not its message,
   * because a message can quote the content, and `JSON.parse` does.
   */
  score(run: RunSummary, toolCalls: readonly ToolCallContent[]): ScoreResult | undefined
}

/**
 * Anything the fold can run.
 *
 * @stable
 */
export type AnyScorer = Scorer | ToolContentScorer

/**
 * Whether a scorer reads tool arguments and results. Such a scorer only runs
 * where the host has revealed tool content.
 *
 * @internal
 */
export function readsToolContent(scorer: AnyScorer): scorer is ToolContentScorer {
  return 'toolContent' in scorer
}
