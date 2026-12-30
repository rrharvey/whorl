/**
 * The run-scoped events a turn writes.
 *
 * Every payload here is permanent. An event is never edited, so a field left
 * out now is a field no historical record will ever have, and a field named
 * badly now is a field named badly forever. That is why this file is bigger
 * than the loop that writes it.
 *
 * Run-scoped means `runId` is set, which is what puts these on the run's own
 * stream with its own `seq` space (see `packages/whorl/src/events/envelope.ts`). The
 * assistant message is not here: `message.appended` is conversation-scoped,
 * because a message outlives the run that produced it.
 */

import type {
  ContentHash,
  ContentPart,
  ConversationId,
  ConversationScopedEvent,
  DurableEvent,
  EventId,
  Initiator,
  JsonValue,
  NodeId,
  RunId,
  RunScopedEvent,
  ToolCallId,
  TransientEvent,
} from '../events/index.js'
import type { ModelUsage, StopReason } from './model.js'
import type { GuardrailNote } from './guardrail-note.js'
import type { OfferedTool, ModelSettings, ToolChoice } from './render.js'
import type { SkillCatalogEntry } from './skills.js'
import type { ToolSlotWrite } from '../tools/index.js'

/**
 * The `run.started` event type.
 *
 * @stable
 */
export const RUN_STARTED = 'run.started'
/**
 * The `run.completed` event type.
 *
 * @stable
 */
export const RUN_COMPLETED = 'run.completed'
/**
 * The `run.failed` event type.
 *
 * @stable
 */
export const RUN_FAILED = 'run.failed'
/**
 * The `run.cancelled` event type.
 *
 * @stable
 */
export const RUN_CANCELLED = 'run.cancelled'
/**
 * The `run.paused` event type.
 *
 * @stable
 */
export const RUN_PAUSED = 'run.paused'
/**
 * The `run.recovered` event type.
 *
 * @stable
 */
export const RUN_RECOVERED = 'run.recovered'
/**
 * The `step.started` event type.
 *
 * @stable
 */
export const STEP_STARTED = 'step.started'
/**
 * The `step.completed` event type.
 *
 * @stable
 */
export const STEP_COMPLETED = 'step.completed'
/**
 * The `step.failed` event type.
 *
 * @stable
 */
export const STEP_FAILED = 'step.failed'
/**
 * The `context.assembled` event type.
 *
 * @stable
 */
export const CONTEXT_ASSEMBLED = 'context.assembled'
/**
 * The `model.request.started` event type.
 *
 * @stable
 */
export const MODEL_REQUEST_STARTED = 'model.request.started'
/**
 * The `model.request.retried` event type.
 *
 * @stable
 */
export const MODEL_REQUEST_RETRIED = 'model.request.retried'
/**
 * The `model.response.completed` event type.
 *
 * @stable
 */
export const MODEL_RESPONSE_COMPLETED = 'model.response.completed'
/**
 * The `model.response.failed` event type.
 *
 * @stable
 */
export const MODEL_RESPONSE_FAILED = 'model.response.failed'
/**
 * The `model.request.abandoned` event type.
 *
 * @stable
 */
export const MODEL_REQUEST_ABANDONED = 'model.request.abandoned'
/**
 * The `model.output.delta` event type.
 *
 * @stable
 */
export const MODEL_OUTPUT_DELTA = 'model.output.delta'
/**
 * The `model.reasoning.delta` event type.
 *
 * @stable
 */
export const MODEL_REASONING_DELTA = 'model.reasoning.delta'
/**
 * The `tool.call.requested` event type.
 *
 * @stable
 */
export const TOOL_CALL_REQUESTED = 'tool.call.requested'
/**
 * The `tool.call.authorized` event type.
 *
 * @stable
 */
export const TOOL_CALL_AUTHORIZED = 'tool.call.authorized'
/**
 * The `tool.call.denied` event type.
 *
 * @stable
 */
export const TOOL_CALL_DENIED = 'tool.call.denied'
/**
 * The `tool.call.started` event type.
 *
 * @stable
 */
export const TOOL_CALL_STARTED = 'tool.call.started'
/**
 * The `tool.call.completed` event type.
 *
 * @stable
 */
export const TOOL_CALL_COMPLETED = 'tool.call.completed'
/**
 * The `tool.call.failed` event type.
 *
 * @stable
 */
export const TOOL_CALL_FAILED = 'tool.call.failed'
/**
 * The `tool.call.expired` event type.
 *
 * @stable
 */
export const TOOL_CALL_EXPIRED = 'tool.call.expired'
/**
 * The `run.progress` event type.
 *
 * @stable
 */
export const RUN_PROGRESS = 'run.progress'
/**
 * The `run.status.changed` event type.
 *
 * @stable
 */
export const RUN_STATUS_CHANGED = 'run.status.changed'
/**
 * The `tool.arguments.delta` event type.
 *
 * @stable
 */
export const TOOL_ARGUMENTS_DELTA = 'tool.arguments.delta'
/**
 * The `context.state.appended` event type.
 *
 * @stable
 */
export const CONTEXT_STATE_APPENDED = 'context.state.appended'
/**
 * The `context.state.denied` event type.
 *
 * @stable
 */
export const CONTEXT_STATE_DENIED = 'context.state.denied'
/**
 * The `guardrail.evaluated` event type.
 *
 * @stable
 */
export const GUARDRAIL_EVALUATED = 'guardrail.evaluated'

/**
 * What a `*.failed` payload carries, everywhere.
 *
 * `run.failed`, `step.failed`, and `model.response.failed` all use this one
 * shape. One shape means a
 * diagnostics reader has one thing to render, and `retriable` is optional
 * because "we do not know" is a real answer and is not the same as "no".
 *
 * @stable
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
 * Sub-agents get no kind of their own — a sub-agent run is just a
 * `run.started` event with `parentRunId` set, not a different `runKind`.
 *
 * Logs written by whorl 0.3 and 0.4 can hold runs of kind `call`, one model call
 * a host made outside any turn. Nothing writes that kind any more, and a reader
 * keeps such a run as it keeps any kind it does not know. The name is retired,
 * so no later kind may take it.
 *
 * @stable
 */
export type RunKind = 'conversation' | 'eval'

/**
 * Whether this event ends the run whose stream it is on. A run stream gets
 * nothing after one: recovery only closes runs that have not ended, and resuming
 * refuses a run that has. A reader that follows run streams can let go of one
 * once it has folded an event this says yes to.
 *
 * @advanced
 */
export function endsRun(event: { readonly type: string }): boolean {
  return event.type === RUN_COMPLETED || event.type === RUN_FAILED || event.type === RUN_CANCELLED
}

/** The setup an eval run came from, minus what it was run against. */
interface EvalProvenanceBase {
  readonly experimentRef?: string
  readonly variantId?: string
  readonly trialIndex?: number
}

/**
 * An eval run that re-ran a recorded run.
 *
 * `sourceConversationId` is required and is not spare: the source run's stream
 * and its blobs are addressed by conversation, and the eval run lives in a
 * conversation of its own, so its envelope names the wrong one. The tenant is
 * not recorded, because an eval run is always in the same tenant as the run it
 * re-ran and the envelope already says which one that is.
 *
 * @stable
 */
export interface RunSourcedEval extends EvalProvenanceBase {
  readonly sourceRunId: RunId
  readonly sourceConversationId: ConversationId
  /** Set when the recorded run was reached through a case rather than named directly. */
  readonly sourceCaseRef?: string
}

/**
 * An eval run built from a written-out case, with no recorded run behind it.
 *
 * @stable
 */
export interface CaseSourcedEval extends EvalProvenanceBase {
  readonly sourceCaseRef: string
  readonly sourceRunId?: never
}

/**
 * Where an eval run came from, so a score can be traced back to the thing that
 * produced it.
 *
 * Two variants rather than one shape with optional fields, so a record that
 * says "this run is an eval" and cannot say what of is not writable at all.
 *
 * @stable
 */
export type EvalProvenance = RunSourcedEval | CaseSourcedEval

/**
 * What a `run.started` event carries.
 *
 * @stable
 */
export interface RunStartedPayload {
  readonly runKind: RunKind
  /**
   * The name of the agent that ran, when the host named one. A host running
   * several agents over one database names each, so metrics, audit and the dev
   * tools can tell their runs apart. Absent on every run written before the
   * field existed, and on a run whose host named no agent, so the version
   * stays at 1.
   */
  readonly agent?: string
  /**
   * Nested as one object rather than several top-level fields, since they are
   * always read together and only mean anything as a set.
   */
  readonly eval?: EvalProvenance
}

/**
 * The `run.started` event.
 *
 * @stable
 */
export type RunStarted = RunScopedEvent<typeof RUN_STARTED, RunStartedPayload>

/**
 * What a `run.completed` event carries.
 *
 * @stable
 */
export interface RunCompletedPayload {
  /** How many steps ran. Countable from the stream, stated so audit needs no join. */
  readonly stepCount: number
  /**
   * The tool call whose result ended the run, with text the host wrote. Absent
   * when a model's answer ended it, which is every run written before this
   * field existed, so the version stays at 1.
   */
  readonly endedBy?: ToolCallId
}

/**
 * The `run.completed` event.
 *
 * @stable
 */
export type RunCompleted = RunScopedEvent<typeof RUN_COMPLETED, RunCompletedPayload>
/**
 * The `run.failed` event.
 *
 * @stable
 */
export type RunFailed = RunScopedEvent<typeof RUN_FAILED, Failure>

/**
 * Cancelled part-way. Carries the partial output, because the transient channel
 * that streamed it is allowed to have dropped every delta.
 *
 * The usage and timing fields are the same three `model.response.failed`
 * carries, and for the same reason: work that was paid for before someone
 * pressed stop still cost money, and this event is the only durable record of
 * it. They are optional because a provider that reports nothing is a real
 * answer. Nothing writes a `run.cancelled` yet — cancellation surfaces today as
 * `model.response.failed` plus `run.failed` — so these went in while the
 * payload was still free to change.
 *
 * @stable
 */
export interface RunCancelledPayload {
  readonly parts: readonly ContentPart[]
  readonly deltaCount: number
  readonly usage?: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
}

/**
 * The `run.cancelled` event.
 *
 * @stable
 */
export type RunCancelled = RunScopedEvent<typeof RUN_CANCELLED, RunCancelledPayload>

/**
 * What recovery did with one call a crash left unfinished.
 *
 * - `failed`: the call got a failed result, and nothing ran again.
 * - `rerun`: the call ran again, under the idempotency key it had before.
 * - `answered`: the host's handler supplied the result.
 *
 * @stable
 */
export type RecoveredCallAction = 'failed' | 'rerun' | 'answered'

/**
 * One unfinished call in a `run.recovered` event.
 *
 * @stable
 */
export interface RecoveredCall {
  readonly toolCallId: ToolCallId
  readonly name: string
  /** What the call's recorded declaration says about running it again. */
  readonly reconciliation: 'retry' | 'unknown-outcome' | 're-execute'
  readonly action: RecoveredCallAction
}

/**
 * What a `run.recovered` event carries: a later process found the run left
 * open by a process that ended, and either ended it or carried it on.
 *
 * @stable
 */
export interface RunRecoveredPayload {
  /** `ended` when recovery closed the run, `carried-on` when it ran the rest of the turn. */
  readonly action: 'ended' | 'carried-on'
  /** The last step the log shows the run starting, or -1 for none. */
  readonly stepIndex: number
  /** Each call that had started and never finished, in the order the log started them. */
  readonly calls: readonly RecoveredCall[]
}

/**
 * The `run.recovered` event.
 *
 * @stable
 */
export type RunRecovered = RunScopedEvent<typeof RUN_RECOVERED, RunRecoveredPayload>

/**
 * What a `step.started` event carries.
 *
 * @stable
 */
export interface StepStartedPayload {
  /** 0-based within the run. */
  readonly stepIndex: number
}

/**
 * The `step.started` event.
 *
 * @stable
 */
export type StepStarted = RunScopedEvent<typeof STEP_STARTED, StepStartedPayload>
/**
 * The `step.completed` event.
 *
 * @stable
 */
export type StepCompleted = RunScopedEvent<typeof STEP_COMPLETED, StepStartedPayload>

/**
 * The payload of `step.failed`: why the step failed.
 *
 * @stable
 */
export interface StepFailedPayload extends Failure {
  readonly stepIndex: number
}

/**
 * The `step.failed` event.
 *
 * @stable
 */
export type StepFailed = RunScopedEvent<typeof STEP_FAILED, StepFailedPayload>

/**
 * A summary that stood in for a range of the transcript. Nothing writes one until compaction.
 *
 * @stable
 */
export interface Substitution {
  readonly fromNodeId: NodeId
  readonly toNodeId: NodeId
  readonly summaryNodeId: NodeId
}

/**
 * The deviation payloads, written as type aliases rather than interfaces
 * on purpose: only an alias picks up an implicit index signature, and that is
 * what lets one of these be passed where a {@link RecordedDeviation} is wanted.
 *
 * @stable
 */
export type EvictedDeviation = {
  readonly kind: 'evicted'
  readonly nodeIds: readonly NodeId[]
  readonly estimatedTokens: number
}

/**
 * Assembly added an error result for a tool call that had none.
 *
 * @stable
 */
export type SynthesizedToolCallDeviation = {
  readonly kind: 'unpaired-tool-call:synthesized'
  readonly toolCallId: ToolCallId
  readonly result: string
}

/**
 * Assembly dropped a tool call that had no result.
 *
 * @stable
 */
export type DroppedToolCallDeviation = {
  readonly kind: 'unpaired-tool-call:dropped'
  readonly toolCallId: ToolCallId
  readonly nodeIds: readonly NodeId[]
}

/**
 * A resolver's fresh output didn't match the hash pinned when the member was
 * written. The model still sees the fresh content — refusing to render it
 * would hide a real answer — but the step is no longer safely reconstructible,
 * which is why `contextIntegrity` drops to `snapshot-only` alongside this.
 *
 * @stable
 */
export type SlotMemberDriftedDeviation = {
  readonly kind: 'slot-member-drifted'
  readonly slot: string
  readonly key?: string
  readonly pinnedHash: ContentHash
  readonly observedHash: ContentHash
}

/**
 * A slot held more members than its declared budget renders, so the oldest
 * ones stayed out of this step's prompt.
 *
 * Nothing removed them — they are still in the slot, and one comes back the
 * moment something newer leaves — so this repeats on every step the slot stays
 * over. It does not downgrade `contextIntegrity`: which members fit follows
 * from the declaration and the tree, unlike a drift, which does not.
 *
 * @stable
 */
export type SlotBudgetEvictedDeviation = {
  readonly kind: 'slot-budget-evicted'
  readonly slot: string
  /**
   * How many members did not fit — a count rather than their keys, so this
   * record's size does not grow with the slot. They are the oldest
   * `evictedCount` of the slot's membership at `headNodeId`, so a reader
   * folding the tree can name them.
   */
  readonly evictedCount: number
  readonly maxMembers: number
}

/**
 * A compaction summarized a stretch of the conversation, and the policy kept
 * some nodes from that stretch anyway, right after the summary.
 *
 * They are results of a tool that declares `keepNewestResults`, with the
 * assistant node that asked for them and every other result that node's calls
 * got. Which nodes those are depends on the tool declarations, which the
 * record does not hold, so the policy writes them down here and a rebuild
 * keeps exactly these.
 *
 * @stable
 */
export type KeptThroughCompactionDeviation = {
  readonly kind: 'kept-through-compaction'
  readonly nodeIds: readonly NodeId[]
}

/**
 * A `bestEffort` pre-assembly hook threw, or was skipped, and the step went
 * on without it rather than failing.
 *
 * Written by the loop, not by `AssemblyPolicy` — a hook running or not
 * changes nothing about how the rendered bytes are decided, so this never
 * reaches `decide`/`replay`. It is spliced onto `context.assembled` the same
 * way `proposalHookVersions` is.
 *
 * @stable
 */
export type ProposalHookSkippedDeviation = {
  readonly kind: 'proposal-hook-skipped'
  readonly hookId: string
  readonly hookVersion: string
  readonly reason: string
}

/**
 * The kinds this build writes. The field is open, so this is not the whole vocabulary.
 *
 * @stable
 */
export type Deviation =
  | EvictedDeviation
  | SynthesizedToolCallDeviation
  | DroppedToolCallDeviation
  | SlotMemberDriftedDeviation
  | SlotBudgetEvictedDeviation
  | KeptThroughCompactionDeviation
  | ProposalHookSkippedDeviation

/**
 * A deviation as it comes back off the log, where the kind may be one this
 * build has never heard of and the fields beside it are whatever a newer
 * producer wrote.
 *
 * The rule is to keep it as recorded: a reconstructor that meets an unknown
 * kind reports "inputs unavailable" rather than trying to re-decide the
 * question the recorded deviation already answered.
 *
 * @stable
 */
export type RecordedDeviation = {
  readonly kind: string
  readonly [field: string]: unknown
}

/**
 * How a new slot member takes the place of an old one: in the same position, or at the end.
 *
 * @stable
 */
export type PlacementPolicy = 'substitute' | 'supersede'

/**
 * Whether the slot block renders after the transcript or in front of it.
 *
 * @stable
 */
export type SlotBlockPosition = 'after' | 'before'

/**
 * Where the payload stops being the same as it will be next step, which is
 * where a provider may cut its cache.
 *
 * Named by region rather than by a number, because a number would mean "the
 * fourth block", and how many blocks there are is an implementation detail of
 * whichever policy laid them out. A region and a node id say the same thing in
 * words a reader already knows.
 *
 * @stable
 */
export type CacheBreakpoint =
  | { readonly region: 'system' }
  | { readonly region: 'slots' }
  | { readonly region: 'transcript'; readonly nodeId: NodeId }

/**
 * Whether a step's prompt can be rebuilt from the log to the same bytes, or
 * only its recorded snapshot remains.
 *
 * @stable
 */
export type ContextIntegrity = 'reconstructible' | 'snapshot-only'

/**
 * A recipe field too big to write on every step.
 *
 * Stated in full — the value and its hash — on the first step of a run, on
 * every change, and again on the cadence {@link RestatementSteps} sets for it.
 * On the steps in between it is a pointer: the same hash, plus the `seq` of the
 * event that last stated it. One hop, and no further, because a pointer always
 * names a full statement.
 *
 * One shape for every such field, so the policy, the loop, and every reader
 * handle all of them with the same two rules. The hash rides the full statement
 * as well as the pointer on purpose: it is what lets the loop track "last full
 * statement" without knowing how any particular field is hashed, and what lets
 * a reader check a pointer against the statement it names instead of trusting
 * the join.
 *
 * @stable
 */
export interface RestatedValue<T> {
  readonly value: T
  readonly hash: ContentHash
}

/**
 * A full statement whose value went to the conversation's blob store instead of
 * into the event.
 *
 * This is still a full statement — a pointer may name it, and the cadence
 * counts from it. What it does not do is carry the bytes, which is the point: a
 * pointer amortizes a big value across the steps of one run, and a blob
 * amortizes it across every run in the conversation, because a pointer's `seq`
 * only means anything inside one run's stream.
 *
 * The blob holds `JSON.stringify(value)` as UTF-8 and is addressed by the hash
 * of those bytes. That is one rule for every restated field, which is what lets
 * the code that writes these stay as field-agnostic as the code that reads
 * them. `hash` beside it is the field's own hash, unchanged and computed the
 * way that field always computes it, so a pointer still checks against it
 * without anyone fetching anything.
 *
 * @stable
 */
export interface RestatedBlob {
  readonly hash: ContentHash
  /** Where the value went. See `StorageDriver.readBlob`. */
  readonly uri: string
}

/**
 * Points back at the event on this stream that last stated the value in full.
 *
 * @stable
 */
export interface RestatedPointer {
  readonly hash: ContentHash
  /** The `seq`, on this same stream, of the event carrying the last full statement. */
  readonly seq: number
}

/**
 * A recipe field as one step records it: its value, a blob holding it, or a
 * pointer to the step that last stated it.
 *
 * @stable
 */
export type Restated<T> = RestatedValue<T> | RestatedBlob | RestatedPointer

/**
 * True when the field states its value rather than pointing back at a step that
 * did — whether the value is in the event or in a blob beside it.
 *
 * This is the question the writing side asks: a pointer may name a full
 * statement, and only a full statement. Use {@link hasValue} for the different
 * question of whether the bytes are already in hand.
 *
 * @stable
 */
export function isStated<T>(field: Restated<T>): field is RestatedValue<T> | RestatedBlob {
  return 'value' in field || 'uri' in field
}

/**
 * True when the value is right here, with nothing to fetch and no hop to
 * follow.
 *
 * Split from {@link isStated} when blob-backed statements arrived, because the
 * two questions stopped having the same answer. A predicate that answered both
 * would have given one of its callers the wrong one silently.
 *
 * @stable
 */
export function hasValue<T>(field: Restated<T>): field is RestatedValue<T> {
  return 'value' in field
}

/**
 * How often each restated field is stated in full on steps where it has not
 * changed.
 *
 * One key per field rather than one shared number: a host with a 200-byte
 * prompt and forty tools and a host with a 60KB prompt and no tools want
 * opposite cadences. And one object rather than one payload field per knob, so
 * the next restated field is a key here, not another piece of permanent
 * top-level surface.
 *
 * @stable
 */
export interface RestatementSteps {
  readonly systemPrompt: number
  readonly tools: number
  readonly slots: number
}

/**
 * Which pre-assembly hooks ran this step, and which event(s) each one
 * produced.
 *
 * `emittedEventIds` names every event a hook's own calls to `propose`/
 * `appendMessage` produced — a denied `context.state.denied` included, since
 * that is exactly what a reader wants traceable back to the hook that tried
 * it.
 *
 * @stable
 */
export interface ProposalHookVersion {
  readonly hookId: string
  readonly hookVersion: string
  readonly emittedEventIds: readonly EventId[]
}

/**
 * The recipe: everything whose output entered the payload, and nothing that
 * would let a reader skip re-deriving it.
 *
 * The payload itself is deliberately absent. `renderedHash` is the proof, which
 * is what lets this event stay small enough to write on every step.
 *
 * @stable
 */
export interface ContextAssembledPayload {
  // ── What was assembled ────────────────────────────────────────────────────
  // The tree the payload was drawn from, and everything assembly did that the
  // tree does not imply.

  /** The leaf. Walk `parentNodeId` to recover the path. */
  readonly headNodeId: NodeId
  readonly substitutions: readonly Substitution[]
  readonly deviations: readonly Deviation[]
  /**
   * Every declared slot's active members, restated like `systemPrompt` and
   * `tools`. Absent when the run declares no slots.
   */
  readonly slots?: Restated<readonly RenderedSlot[]>
  /**
   * Which pre-assembly hooks ran this step. Absent when the run declares
   * none. Additive to the payload — this is why `CONTEXT_ASSEMBLED`'s
   * version does not bump for it: an older reader that has never heard of a
   * hook just ignores the field, same as it ignores any key it doesn't
   * recognize.
   */
  readonly proposalHookVersions?: readonly ProposalHookVersion[]

  // ── Where it went ─────────────────────────────────────────────────────────
  // These three can differ between otherwise-identical runs and change what's
  // being compared, so the recipe states them explicitly rather than leaving a
  // reader to guess them from `rendererVersion` — one renderer serves every
  // model a provider offers, so its version alone doesn't say which model,
  // provider, or model settings were actually used.

  readonly model: string
  readonly providerId: string
  readonly modelSettings: ModelSettings
  /**
   * What this step allowed the model to do with the tools, exactly as the
   * renderer was given it. Absent when the host said nothing, which is also
   * every record written before the field existed. Both render with no
   * tool-choice field, so a reader treats absent as "the provider's default".
   *
   * The loop writes it, and the policy does not. A tool choice changes the
   * request and never the blocks, so assembly has nothing to decide about it.
   * A new optional field is why `CONTEXT_ASSEMBLED`'s version does not bump
   * for it: an older reader ignores a key it does not recognize.
   */
  readonly toolChoice?: ToolChoice
  /**
   * The notes guardrails asked the model to read before it writes a step
   * again, in the order they were asked, each with the text the request sent.
   * The loop adds them as one user block at the end of the request, after the
   * policy decided, and writes them here, so a rebuild adds the same block.
   * Absent on a step no retry came before. A new optional field is why
   * `CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader
   * ignores a key it does not recognize.
   */
  readonly guardrailNotes?: readonly GuardrailNote[]
  /**
   * The JSON Schema the step's reply had to match, exactly as the renderer
   * was given it. Absent when the reply was free text, which is also every
   * record written before the field existed. The loop writes it, and a
   * rebuild hands it back to the renderer. A new optional field is why
   * `CONTEXT_ASSEMBLED`'s version does not bump for it.
   */
  readonly replySchema?: Readonly<Record<string, unknown>>

  // ── The system prompt ─────────────────────────────────────────────────────
  // Either the text, or a pointer back to the step that last stated it.

  /**
   * The configured text, restated.
   *
   * The text and not the rendered region: the date line is derived from
   * `assembledAt` and `includeDate`, both of which are here, so recording the
   * rendered region would record the same fact twice and let the two disagree.
   *
   * Absent when the host declared no prompt.
   */
  readonly systemPrompt?: Restated<string>
  /**
   * Which template produced the text. An explainability input — the text is
   * recorded beside it, so this no longer has to identify the bytes.
   */
  readonly systemPromptVersion?: string

  // ── The tools ─────────────────────────────────────────────────────────────
  // Either the offered tools, or a pointer back to the step that last stated
  // them.

  /**
   * The request-facing slice of every offered declaration, restated.
   *
   * Recorded because the schemas enter the payload and so enter `renderedHash`.
   * A record that only named their versions could not back that hash up — a
   * reconstructor would need a registry, and "the host still has the same
   * schemas" is an assumption with nothing checking it.
   *
   * Absent when the run offers no tools.
   */
  readonly tools?: Restated<readonly OfferedTool[]>
  /**
   * `name@schemaVersion` for every tool the request offered, in the order it
   * offered them.
   *
   * An explainability input, on every record, so a reader can see what was on
   * the table without following a pointer.
   *
   * Empty on a run with no tools, so a reader can tell "no tools" from an older
   * record that never had the field.
   */
  readonly toolSchemaVersions: readonly string[]

  // ── The skills ────────────────────────────────────────────────────────────

  /**
   * The skill catalog the system part listed, restated like `systemPrompt`,
   * and on the same cadence, because the catalog is part of the system part.
   *
   * Recorded because the catalog enters the payload, and because whether it
   * was there decides which tool results the policy left unescaped. Absent
   * when the agent declares no skills. An entry lists the tools that skill
   * holds back, so a reader can tell why a step's `tools` left one out. A
   * new optional field is why
   * `CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader
   * ignores a key it does not recognize.
   */
  readonly skills?: Restated<readonly SkillCatalogEntry[]>

  // ── Which code ran ────────────────────────────────────────────────────────
  // Anything whose output entered the payload. Named after roles, not after one
  // way of filling them: a host that fills a role differently still has
  // something to record.

  readonly assemblyPolicyId: string
  readonly assemblyPolicyVersion: number
  readonly reducerVersion: string
  readonly rendererVersion: string
  /** `id@version` for every resolver a slot actually called this step. Empty if none ran. */
  readonly resolverVersions: readonly string[]
  /**
   * `id@version` for every member renderer a slot actually used this step —
   * host code that turns one slot member into the text the model sees.
   *
   * Its own field rather than more entries in `resolverVersions`, which means
   * "every resolver that ran" and nothing else. Putting renderers in there would
   * quietly change what that field says for every reader already using it.
   *
   * Empty when no slot declares one. Absent on a record written before this
   * field existed, which is safe to read as empty for the same reason — no
   * renderer could have run under a build that had none.
   */
  readonly memberRendererVersions?: readonly string[]
  /** Required whenever budgeting is size-based, which it always is here. */
  readonly budgetEstimatorVersion: string

  // ── Declared configuration ────────────────────────────────────────────────
  // Host settings that change the rendered bytes or the record's own shape. A
  // reconstructor handed none of these would have to be told them out of band,
  // and "the host will pass the same config next time" is an assumption with
  // nothing checking it.
  //
  // `budgetLimit` and `headroom` are deliberately not here. They change which
  // nodes survive rather than how a surviving node renders, and that decision
  // is in `deviations[]` already.

  readonly placementPolicy: PlacementPolicy
  /**
   * Where the slot block went: after the transcript, or in front of it. Moving
   * it moves bytes, so a rebuild that guessed would not reproduce the payload.
   * From `whorl/default@8`, a slot that declared its own position says so on
   * its entry in `slots`, and this names where every other slot went.
   *
   * Absent when whatever wrote the record has no such setting — an older build
   * of the default policy, or a host's own policy — and `assemblyPolicyId` with
   * `assemblyPolicyVersion` says which one that was. A new optional field is why
   * `CONTEXT_ASSEMBLED`'s version does not bump for it: an older reader ignores
   * a key it does not recognize.
   */
  readonly slotBlockPosition?: SlotBlockPosition
  /** `slot@version` for every declared slot, naming which ordering code laid out its members. */
  readonly slotOrderingVersions: readonly string[]
  /** The cadence of each restated field, so a reader knows how far back a pointer may reach. */
  readonly restatementSteps: RestatementSteps
  readonly includeDate: boolean
  readonly includeInterrupted: boolean
  /**
   * Written only as `false`, on a step whose host turned off the notice that
   * tells the model how to read slot content and tool results.
   *
   * Absent means the notice was on, or that the policy that ran has no notice
   * at all. `assemblyPolicyVersion` says which: `whorl/default` writes the
   * notice from version `5`. Which sentences it held follows from the slots
   * and tools the same record states, so they are not repeated here.
   */
  readonly dataNotice?: false

  // ── What varied when this ran ─────────────────────────────────────────────
  // The two inputs assembly cannot re-derive on its own.

  /** The only entropy assembly may read. Absent when the policy samples nothing. */
  readonly rngSeed?: string
  /**
   * The clock value assembly used. If the date reaches the prompt in any form
   * it comes from here — reading the wall clock inside assembly would make the
   * payload unreconstructible with nothing to show for it.
   */
  readonly assembledAt: number

  // ── The result ────────────────────────────────────────────────────────────

  /**
   * Where the policy told the renderer to end the cacheable front of the
   * payload. Absent when there was nothing stable to cache, and on a record
   * written before this field existed.
   *
   * Worked out from the layout rather than set by the host: which part of the
   * payload the next step will render identically depends on where the slot
   * block went and on whether anything was evicted. Recorded because a request
   * with the cut in a different place is a different request.
   *
   * This names the last marker. Under `whorl/default@4`, a slot block that
   * renders in front of the transcript also gets a marker at its own end
   * whenever this one is in the transcript. That second marker follows from
   * where each slot went and this field, so the record does not repeat it.
   * `region: 'slots'` names the slot block in front of the transcript, which
   * is the only slot block that ever carries a marker.
   */
  readonly cacheBreakpoint?: CacheBreakpoint
  readonly renderedHash: ContentHash
  readonly contextIntegrity: ContextIntegrity
}

/**
 * The `context.assembled` event.
 *
 * @stable
 */
export type ContextAssembled = RunScopedEvent<typeof CONTEXT_ASSEMBLED, ContextAssembledPayload>

/**
 * The request left. This event's `id` is the `anchorId` every delta of the
 * response carries.
 *
 * Logs written by whorl 0.3 and 0.4 can also hold `request` here, and logs from
 * 0.4 can hold `purpose`, on the sub-run a tool's own model call wrote. Nothing
 * writes them now, and a reader ignores them as it ignores any field it does
 * not know.
 *
 * @stable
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

/**
 * The `model.request.started` event.
 *
 * @stable
 */
export type ModelRequestStarted = RunScopedEvent<
  typeof MODEL_REQUEST_STARTED,
  ModelRequestStartedPayload
>

/**
 * One attempt failed with a service-level error and the adapter is trying
 * again. A rate limit, an overload, a server error, a dropped connection.
 *
 * One event per failed attempt, staged before the wait begins. A request that
 * exhausts its retries still ends in `model.response.failed`. This event is
 * what explains a slow response: the waits it records sit inside the gap
 * between `model.request.started` and the response event.
 *
 * @stable
 */
export interface ModelRequestRetriedPayload {
  /** 1-based. The attempt that failed. The retry is attempt + 1. */
  readonly attempt: number
  /** Stable and machine-readable, same vocabulary as `model.response.failed`. */
  readonly code: string
  /** For a human. Never parsed. */
  readonly message: string
  /** HTTP status, where the provider gave one. Absent on a connection error. */
  readonly status?: number
  /** How long the provider asked us to wait, read off its retry-after headers. */
  readonly retryAfterMs?: number
  /** How long the adapter actually waited before the next attempt. */
  readonly delayMs: number
}

/**
 * The `model.request.retried` event.
 *
 * @stable
 */
export type ModelRequestRetried = RunScopedEvent<
  typeof MODEL_REQUEST_RETRIED,
  ModelRequestRetriedPayload
>

/**
 * Timing and usage for one response, never cumulative.
 *
 * The output itself is not here. It rides `message.appended`, and writing it
 * twice would double the cost of every turn to say the same thing. Logs written
 * by whorl 0.4 can hold a `response` body here on a tool's sub-run, which a
 * reader ignores.
 *
 * `firstTokenAt` is measured by the adapter and recorded here because the only
 * other witness to it is the transient channel, which is allowed to drop
 * everything.
 *
 * @stable
 */
export interface ModelResponseCompletedPayload {
  readonly stopReason: StopReason
  readonly usage: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  readonly deltaCount: number
  /** Attempts that failed and were retried before this response. Absent means none. */
  readonly retries?: number
  /**
   * Present when the step required a tool call and the model asked for none.
   * That answer never became a message, so this is the only record of what
   * the model wrote. The run went on to its next step.
   */
  readonly missedToolCall?: { readonly parts: readonly ContentPart[] }
  /**
   * Present when the step had a reply schema and the reply missed it: the
   * model refused, stopped at the token limit, wrote text that is not JSON, or
   * wrote JSON the schema rejected. That text never became a message, so this
   * is the only record of it, tagged `internal` so no client is sent it.
   * `problem` says what was wrong, in the words a retry's note sends. The run
   * either failed or retried the step.
   */
  readonly invalidReply?: { readonly parts: readonly ContentPart[]; readonly problem: string }
}

/**
 * The `model.response.completed` event.
 *
 * @stable
 */
export type ModelResponseCompleted = RunScopedEvent<
  typeof MODEL_RESPONSE_COMPLETED,
  ModelResponseCompletedPayload
>

/**
 * A host's guardrail checked a step's final text before it was sent or stored.
 *
 * Written for every check, an allow as much as a replace or an edit. A review
 * that asks whether the check ran needs the allows too, and an event that only
 * fired on a refusal could not show it.
 *
 * On a replace, an edit or a retry, `withheld` holds the text the check was
 * handed, tagged `internal` so no client is ever sent it. The conversation
 * holds only the text the guardrails chose, so a later turn never reads the
 * withheld text.
 *
 * The event also says what the check was given, by id. `headNodeId` is the
 * last node of the path it read, and `toolCallIds` are the calls the model
 * asked for beside the text. On an allow the text it judged is the reply the
 * step appends, so the event does not copy it. A model call the host made
 * inside the check is not recorded here. The host keeps that record and joins
 * it back by the event's `runId` and `stepId`.
 *
 * @stable
 */
export interface GuardrailEvaluatedPayload {
  /** The guardrail's own name and version, as the host declared them. */
  readonly guardrailId: string
  readonly guardrailVersion: string
  readonly stepIndex: number
  /**
   * `allow` sent the text as the model wrote it. `replace` sent a text the
   * host wrote in its place. `edit` sent the model's text with parts taken
   * out or changed. A newer build may write a verdict this one does not know,
   * so a reader keeps an unknown one as a string. `error` means the check
   * threw. The step then fails with `guardrail-failed` and nothing is sent.
   */
  readonly verdict: 'allow' | 'replace' | 'edit' | 'error' | 'retry'
  /** Short codes the host gave for a replace, an edit or a retry, such as `link`. Absent on an allow. */
  readonly reasons?: readonly string[]
  /**
   * The text the check was handed, on a replace, an edit, an error or a retry.
   * Never on an allow, which passes that text on unchanged.
   */
  readonly withheld?: ContentPart
  /**
   * On a retry, the host's note as the check wrote it, tagged `internal`. The
   * request carries it inside a tag, as `context.assembled` records it.
   */
  readonly note?: ContentPart
  /** What became of a retry. Present only on the verdict `retry`. */
  readonly retry?: GuardrailRetryOutcome
  /**
   * `ending` when the check judged the text a tool's result offered to end
   * the turn with. Absent when it judged the model's reply.
   */
  readonly subject?: 'ending'
  /** On an ending: the tool call whose result offered the text. */
  readonly fromToolCall?: ToolCallId
  /** The last node of the path the check read. The step's reply is appended under it. */
  readonly headNodeId?: NodeId
  /** The calls the model asked for beside the text. Absent when there were none. */
  readonly toolCallIds?: readonly ToolCallId[]
  /** How long `check` took, in milliseconds, including any call the host made inside it. */
  readonly durationMs?: number
}

/**
 * What the loop did with a guardrail's `retry`.
 *
 * With `retried`, the step's text was kept off the conversation, and the run
 * took one more step with the note. With `fallback`, the loop could not retry
 * and used the guardrail's fallback verdict as its verdict for the step.
 *
 * @stable
 */
export interface GuardrailRetryOutcome {
  readonly outcome: 'retried' | 'fallback'
  /** Retries this guardrail had used in the run before this one. */
  readonly retriesUsed: number
  /** The most retries this guardrail may ask for in one run. */
  readonly maxRetries: number
  /**
   * Why the loop could not retry. `tool-calls`: the step asked for tools.
   * `limit`: the guardrail had used every retry. `max-steps`: the run had no
   * step left. Present only with `fallback`.
   */
  readonly fallbackReason?: 'tool-calls' | 'limit' | 'max-steps'
  /** The fallback verdict the loop applied. Present only with `fallback`. */
  readonly applied?: 'allow' | 'replace' | 'edit'
}

/**
 * The `guardrail.evaluated` event.
 *
 * @stable
 */
export type GuardrailEvaluated = RunScopedEvent<
  typeof GUARDRAIL_EVALUATED,
  GuardrailEvaluatedPayload
>

/**
 * The stream broke. Carries the partial output, unlike its completed sibling.
 *
 * The asymmetry is the point. On success the output is a message, so the event
 * points at it. On failure there may be no message — a stale head loses the
 * race — and this event is then the only record that any of it existed.
 *
 * @stable
 */
export interface ModelResponseFailedPayload extends Failure {
  readonly parts: readonly ContentPart[]
  readonly deltaCount: number
  readonly usage?: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  /** Attempts that failed and were retried before this one. Absent means none. */
  readonly retries?: number
}

/**
 * The `model.response.failed` event.
 *
 * @stable
 */
export type ModelResponseFailed = RunScopedEvent<
  typeof MODEL_RESPONSE_FAILED,
  ModelResponseFailedPayload
>

/**
 * A request whose process ended before any response was recorded, closed by
 * recovery in a later process.
 *
 * Neither response event fits, because each would claim something nobody
 * knows. `model.response.failed` says the provider answered with an error, and
 * `run.cancelled` says somebody stopped the run. What recovery knows is
 * narrower: the request went out, the process that sent it is gone, and no
 * response reached the log. The provider may still have billed all of it.
 *
 * `causedBy` is the `model.request.started` it closes. Recovery writes it, so
 * the envelope's `initiator` is `system`. The run then ends with `step.failed`
 * and `run.failed` carrying the same code.
 *
 * @stable
 */
export type ModelRequestAbandonedPayload = Failure

/**
 * The `model.request.abandoned` event.
 *
 * @stable
 */
export type ModelRequestAbandoned = RunScopedEvent<
  typeof MODEL_REQUEST_ABANDONED,
  ModelRequestAbandonedPayload
>

/**
 * One piece of streamed output. Never durable, never sequenced.
 *
 * `deltaIndex` is one counter per `anchorId`, shared by output and reasoning,
 * so a consumer can order a reasoning delta against the text delta beside it.
 *
 * @stable
 */
export interface ModelDeltaPayload {
  /** The `model.request.started` event's `id`. */
  readonly anchorId: EventId
  /** 0-based per anchor, gap-free as emitted. A gap is coalescing or a drop, and both are legal. */
  readonly deltaIndex: number
  readonly text: string
}

/**
 * The `model.output.delta` event.
 *
 * @stable
 */
export type ModelOutputDelta = TransientEvent<typeof MODEL_OUTPUT_DELTA, ModelDeltaPayload>
/**
 * The `model.reasoning.delta` event.
 *
 * @stable
 */
export type ModelReasoningDelta = TransientEvent<typeof MODEL_REASONING_DELTA, ModelDeltaPayload>

/**
 * Tool arguments, as the model streams them.
 *
 * Its `anchorId` is the `model.request.started` event, not
 * `tool.call.started` — even though this is a tool-related delta. It has to
 * be `model.request.started`: the arguments arrive while the model is still
 * answering, before the call has even been requested, let alone started.
 * Which call they belong to rides the envelope's `toolCallId`, which the
 * provider gives us when the block opens.
 *
 * @stable
 */
export type ToolArgumentsDelta = TransientEvent<typeof TOOL_ARGUMENTS_DELTA, ModelDeltaPayload>

/**
 * What host code said about the work it is doing for a run: a tool's handler,
 * a hook, a reply check or a resolver.
 *
 * Advisory: unlike a delta, no later durable event repeats it. A reader may
 * show it and must not depend on it. The envelope carries a `toolCallId` only
 * when a tool's handler sent it.
 *
 * @stable
 */
export interface RunProgressPayload {
  /**
   * 0-based across the run, whoever sent it, and gap-free as emitted. A gap
   * means one was dropped. A paused run counts from 0 again when it resumes.
   */
  readonly index: number
  /** What the code passed. The host and its client agree on its shape. */
  readonly data: JsonValue
}

/**
 * The `run.progress` event.
 *
 * @stable
 */
export type RunProgress = TransientEvent<typeof RUN_PROGRESS, RunProgressPayload>

/**
 * The model asked for a call. Written for every call in the response, before
 * anything decides whether it may run.
 *
 * The arguments are recorded here exactly as they arrived, parsed or not. A
 * call whose JSON never finished is still a thing the model did, and it is the
 * `unpaired-tool-call:dropped` case downstream.
 *
 * The call's own id rides the envelope as `toolCallId`, like `stepId`. It is
 * not repeated in the payload.
 *
 * @stable
 */
export interface ToolCallRequestedPayload {
  readonly name: string
  readonly arguments: ContentPart
  /**
   * The ids the model was offered, where the offer was constructed rather than
   * fixed.
   *
   * Recorded so that when a client fulfills the result itself, it can be
   * checked against what was actually offered to the model, instead of being
   * trusted blindly. Absent when nothing built a candidate set.
   */
  readonly candidateIds?: readonly string[]
}

/**
 * The `tool.call.requested` event.
 *
 * @stable
 */
export type ToolCallRequested = RunScopedEvent<typeof TOOL_CALL_REQUESTED, ToolCallRequestedPayload>

/**
 * A call to a tool that sets `needsApproval` may run.
 *
 * `human` means a person said yes, and the event's envelope names who as its
 * principal. `policy` means the tool's approval function answered that this
 * call needs no one. A tool without `needsApproval` writes neither, and goes
 * straight from requested to started.
 *
 * @stable
 */
export interface ToolCallAuthorizedPayload {
  readonly decidedBy: 'policy' | 'human'
}

/**
 * The `tool.call.authorized` event.
 *
 * @stable
 */
export type ToolCallAuthorized = RunScopedEvent<
  typeof TOOL_CALL_AUTHORIZED,
  ToolCallAuthorizedPayload
>

/**
 * The call will not run, and nothing was attempted.
 *
 * `Failure`-shaped, because "denied" and "failed" want the same three fields
 * and a reader rendering one can render the other. The difference is in the
 * type: denied means the framework refused, failed means the tool broke.
 *
 * The loop writes one with code `unknown-tool` when the model names a tool
 * nothing declared, and one with `tool-not-offered` when the model names a
 * declared tool that its step's settings left out. A call a person declined
 * gets one with code `declined`, written as the person who answered.
 *
 * @stable
 */
export type ToolCallDenied = RunScopedEvent<typeof TOOL_CALL_DENIED, Failure>

/**
 * The record that a tool call is about to run, written to disk before it
 * actually runs. If the process crashes right after, this is the only
 * evidence the call was attempted — read the fields as a set: they are what
 * a resumed process has to reconcile with, months later, with no memory and
 * possibly a changed declaration.
 *
 * @stable
 */
export interface ToolCallStartedPayload {
  readonly name: string
  /**
   * Always present, whatever the tool declared. The framework generates it
   * before execution and passes it to the tool, and the implementer decides
   * whether to use it.
   */
  readonly idempotencyKey: string
  /**
   * The declaration's answers, recorded rather than looked up.
   *
   * Reconciliation reads these, not today's declaration. A tool that flipped
   * `honorsIdempotencyKey` since this record was written must not cause a
   * historical dangling intent to be retried under the new rule — the old call
   * was made under the old promise.
   */
  readonly effectful: boolean
  readonly honorsIdempotencyKey: boolean
  /**
   * Set when this call ran at the same time as other calls of its step. Absent
   * on a call that ran alone.
   */
  readonly batch?: ToolCallBatch
}

/**
 * The calls of one step that the loop ran at the same time, because each of
 * their tools set `concurrent`.
 *
 * @stable
 */
export interface ToolCallBatch {
  /** Every call in the batch, this one included, in the order the model asked for them. */
  readonly toolCallIds: readonly ToolCallId[]
  /**
   * How many of them could run at once. With fewer than there are calls, a
   * call waited for a place, and its `tool.call.started` is written when it
   * got one.
   */
  readonly concurrency: number
}

/**
 * The `tool.call.started` event.
 *
 * @stable
 */
export type ToolCallStarted = RunScopedEvent<typeof TOOL_CALL_STARTED, ToolCallStartedPayload>

/**
 * The run stopped and the process may exit, waiting on a client-side tool.
 *
 * Every event up to and including this one is written to the log first, so
 * on resume the process can figure out where it left off just by reading the
 * log back. The tool call being waited on is identified by `refs.toolCallId`
 * (same as on `tool.call.started`), not repeated here.
 *
 * @stable
 */
export interface RunPausedPayload {
  readonly stepIndex: number
  /**
   * The conversation head as it stood when the run suspended — the assistant
   * node, or the last tool node appended before the suspending call, whichever
   * is later.
   *
   * Resume submits this as `expectedHeadNodeId` on the tool node it appends.
   * Recording it here is what lets resume propose "continue from node X" from
   * the log alone, with no tree walk: if the user forked while suspended, this
   * no longer matches the tree's actual head, and the submission is rejected
   * the same way any other stale head is.
   */
  readonly head: NodeId
  /**
   * What the run waits for. `result` is a client-side tool's answer, after a
   * `tool.call.started`. `approval` is a person's decision on a call that has
   * not started. Left out on a log written before approvals existed, which
   * means `result`.
   */
  readonly waitingFor?: PauseReason
}

/**
 * What a paused run waits for: a client-side tool's `result`, or an `approval`.
 *
 * @stable
 */
export type PauseReason = 'result' | 'approval'

/**
 * The `run.paused` event.
 *
 * @stable
 */
export type RunPaused = RunScopedEvent<typeof RUN_PAUSED, RunPausedPayload>

/**
 * The recorded call that answered a replayed one.
 *
 * Named rather than written inline on {@link FulfilledBy}, so the thing that
 * produces one and the event that carries it cannot drift apart.
 *
 * @stable
 */
export interface FixtureProvenance {
  readonly sourceRunId: RunId
  readonly sourceToolCallId: ToolCallId
  /**
   * How closely the recorded call matched this one. Left open rather than a
   * fixed set, so a tier this build never heard of still reads back.
   */
  readonly matchTier: string
}

/**
 * Where a result came from. The `fixture` block is set when the result was
 * replayed from a previously recorded eval run instead of produced live, and
 * records which run and call it came from and how closely it matched.
 *
 * @stable
 */
export interface FulfilledBy {
  /** `tool` ran it here, `client` sent it back, `system` synthesized or replayed it. */
  readonly kind: 'tool' | 'client' | 'system'
  readonly fixture?: FixtureProvenance
}

/**
 * The tool answered. `isError` covers the answer being "no".
 *
 * A refusal is a completion, not a failure. The tool ran, the world replied,
 * and the model needs to see the reply. {@link ToolCallFailed} is the other
 * thing: the tool never got to answer.
 *
 * Logs written by whorl 0.1 to 0.4 can also hold `spend` here and on
 * `tool.call.failed`: quantities a handler reported through a meter whorl no
 * longer offers. Logs from 0.4 can hold `detail` here, a record a handler made
 * of how it reached its answer. A reader ignores both fields.
 *
 * @stable
 */
export interface ToolCallCompletedPayload {
  readonly name: string
  readonly result: ContentPart
  readonly isError: boolean
  /** `tool.call.started.ts` to now. Stated so metrics needs no join. */
  readonly durationMs: number
  readonly fulfilledBy: FulfilledBy
  /**
   * The answer the result offered to end the turn with, as an inline text
   * part. Set only when the handler's `ToolResult` carried `endTurn`.
   *
   * Recorded as offered. When two calls in one step both offer one, the first
   * wins, and `run.completed.endedBy` names it. A replay reads this field back,
   * so the replayed run ends the same way. Optional, and the version stays at
   * 1: a record written before this field existed offered nothing.
   *
   * Tagged `model-output`, or `internal` when a guardrail of the run checks
   * endings, so a client never reads the text before the check decides.
   */
  readonly endTurn?: ContentPart
  /**
   * The slot writes the result carried, in order, as the tool asked for them.
   * A value that was a secret is replaced by its proof here, as everywhere.
   *
   * What each write came to is on its own `context.state.appended` or
   * `context.state.denied` event. This field is what the tool asked for, kept
   * on the run's stream so a replay can ask for the same writes. Optional, and
   * the version stays at 1: a record written before it existed wrote nothing.
   */
  readonly slots?: readonly ToolSlotWrite[]
}

/**
 * The `tool.call.completed` event.
 *
 * @stable
 */
export type ToolCallCompleted = RunScopedEvent<typeof TOOL_CALL_COMPLETED, ToolCallCompletedPayload>

/**
 * The tool threw, timed out, or was cancelled. It never produced a result.
 *
 * @stable
 */
export interface ToolCallFailedPayload extends Failure {
  readonly name: string
  readonly durationMs: number
  /**
   * Set when the failure was replayed from a recorded one rather than produced
   * here, and then it names the recorded call it came from.
   *
   * Optional, and the version stays at 1: a record written before this field
   * existed reads back as "not replayed", which is what it was. A tool that
   * really failed here leaves it out — nothing has ever needed to say "this
   * failure is genuine", and a field that is absent for two different reasons
   * would be worse than one absent for one.
   */
  readonly fulfilledBy?: FulfilledBy
}

/**
 * The `tool.call.failed` event.
 *
 * @stable
 */
export type ToolCallFailed = RunScopedEvent<typeof TOOL_CALL_FAILED, ToolCallFailedPayload>

/**
 * A suspended call waited past its timeout.
 *
 * **Conversation-scoped**, and the only tool event that is — every other tool
 * event is scoped to the run. This is the one exception because a suspension
 * can outlive the run that started it: the process exits, the tab never comes
 * back, and the expiry has to land somewhere the run's stream cannot reach.
 *
 * That is also why it is not in {@link DurableRunEvent} or
 * {@link RUN_EVENT_VERSIONS}: neither is keyed by anything a conversation-scoped
 * event has. Its version travels separately, as {@link TOOL_CALL_EXPIRED_VERSION}.
 *
 * @stable
 */
export interface ToolCallExpiredPayload {
  readonly name: string
  /** The run that started it, since the envelope's `runId` is absent on this scope. */
  readonly runId: RunId
  readonly waitedMs: number
  /** What it was waiting under, per the three-layer resolution in `@rharvey/whorl/tools`. */
  readonly timeoutMs: number
}

/**
 * The `tool.call.expired` event.
 *
 * @internal
 */
export type ToolCallExpired = ConversationScopedEvent<
  typeof TOOL_CALL_EXPIRED,
  ToolCallExpiredPayload
>

/**
 * `tool.call.expired`'s payload version. Separate from {@link RUN_EVENT_VERSIONS}, which only keys run-scoped types.
 *
 * @stable
 */
export const TOOL_CALL_EXPIRED_VERSION = 1

/**
 * A run started, paused, or finished — mirrored onto the conversation stream.
 *
 * The run's own lifecycle events live on the run stream, and a reader can only
 * find that stream if it already knows the run's id. A fresh client watching
 * just the conversation — a page that reloaded mid-run — has no way to learn
 * that id, so this marker restates the bare minimum on the stream every
 * subscriber already has. The run stream stays the source of truth for what
 * happened inside the run; this only says which run is active right now.
 *
 * **Conversation-scoped**, like {@link ToolCallExpired}, and versioned
 * separately from {@link RUN_EVENT_VERSIONS} for the same reason.
 *
 * @stable
 */
export interface RunStatusChangedPayload {
  /** The run this is about, since the envelope's `runId` is absent on this scope. */
  readonly runId: RunId
  /** `running` covers both a fresh start and a resume after a pause. */
  readonly status: 'running' | 'paused' | 'finished'
  /** Set when `status` is `paused`: the call the run is waiting on. */
  readonly toolCallId?: ToolCallId
  /**
   * Set when `status` is `paused`: whether the run waits for a client-side
   * tool's `result` or for a person's `approval`. Left out on a log written
   * before approvals existed, which means `result`.
   */
  readonly waitingFor?: PauseReason
}

/**
 * The `run.status.changed` event.
 *
 * @internal
 */
export type RunStatusChanged = ConversationScopedEvent<
  typeof RUN_STATUS_CHANGED,
  RunStatusChangedPayload
>

/**
 * `run.status.changed`'s payload version. Separate from {@link RUN_EVENT_VERSIONS}, which only keys run-scoped types.
 *
 * @stable
 */
export const RUN_STATUS_CHANGED_VERSION = 1

/**
 * What kind of member a recorded slot operation carried: either a reference
 * to something else, or a value included directly.
 *
 * This mirrors `SlotMember` in the slots package, but is written out again
 * here rather than imported. A stored event's shape should not shift just
 * because a config type in another package changed — the slots package's
 * type is free to grow fields useful for validating config, without that
 * automatically becoming part of every past event's shape.
 *
 * A `ref` also carries `versionId` (which version it points to) and
 * `contentHash` (what the resolver produced from it, hashed once when it
 * was written). Both have to be there from the start — there's no way to
 * add them to an old event later.
 *
 * @stable
 */
export type RecordedSlotMember =
  | {
      readonly kind: 'ref'
      readonly ref: string
      readonly versionId: string
      readonly contentHash: ContentHash
    }
  | { readonly kind: 'value'; readonly value: ContentPart }

/**
 * One member of a slot, as it was pinned, in the order it was rendered.
 *
 * @stable
 */
export interface RenderedSlotMember {
  /** Present for a "set" slot's member; absent for a "register" slot's one value. */
  readonly key?: string
  readonly member: RecordedSlotMember
}

/**
 * One declared slot's active members at assembly time.
 *
 * @stable
 */
export interface RenderedSlot {
  readonly slot: string
  readonly members: readonly RenderedSlotMember[]
  /**
   * Present only for a slot the host vouches for, because its members go out
   * in a different tag. Absent means `external`, which is also every record
   * written before the field existed.
   */
  readonly trust?: 'host'
  /**
   * Present only for a slot that went on the other side of the transcript from
   * the record's `slotBlockPosition`, because it declared a position of its
   * own. Absent means the slot went where `slotBlockPosition` says, which is
   * also every record written before the field existed.
   */
  readonly position?: SlotBlockPosition
}

/**
 * A member before it's been resolved: no `contentHash` yet.
 *
 * `context.state.denied` uses this. A denied write never runs the resolver
 * — we check permission first, so a refused write never needed one.
 *
 * @internal
 */
export type AttemptedSlotMember =
  | { readonly kind: 'ref'; readonly ref: string; readonly versionId: string }
  | { readonly kind: 'value'; readonly value: ContentPart }

interface ContextStateFields {
  readonly slot: string
  /**
   * Which of the three places this operation applies to: the whole
   * conversation, just this run, or just this run's private sub-work.
   * `run` and `local` operations are both written to the same run stream,
   * so this field is what tells those two apart — nothing else on the event
   * does.
   */
  readonly scope: 'conversation' | 'run' | 'local'
  /**
   * The conversation node this operation was written against — whatever the
   * current message was at the moment of the write. Absent when the
   * conversation had no messages yet, the same way `path.moved`'s
   * `fromNodeId` is absent for that case.
   *
   * This field is what makes it possible to correctly answer "what does
   * this slot look like from this point in the conversation" after someone
   * has branched the conversation. Without it, an operation written after a
   * fork on the old branch would wrongly still apply to the new branch. It
   * has to be recorded on every operation from the very first one — there
   * is no way to add it to an old event later.
   */
  readonly anchor?: NodeId
  /**
   * The operation's own actor — who `checkOperation` gated `addBy`/`removeBy`
   * against — as opposed to the envelope's `initiator`, which is who actually
   * wrote the event. A pre-assembly hook can make the two disagree: the
   * loop stages everything a hook proposes under `initiator: 'system'`, even
   * when the operation the hook built says `model` or `user`. Without this
   * field, which side of that pair a historical record meant would be
   * unrecoverable the moment it happened, so it is recorded on every
   * operation from here on rather than assumed to equal the envelope's.
   */
  readonly initiator: Initiator
}

export interface StateSetRecorded extends ContextStateFields {
  readonly op: 'state.set'
  readonly member: RecordedSlotMember
}

export interface StateClearRecorded extends ContextStateFields {
  readonly op: 'state.clear'
}

export interface StateAddRecorded extends ContextStateFields {
  readonly op: 'state.add'
  readonly key: string
  readonly member: RecordedSlotMember
}

export interface StateRemoveRecorded extends ContextStateFields {
  readonly op: 'state.remove'
  readonly key: string
}

/**
 * A slot operation that was allowed and recorded.
 *
 * The first genuinely dual-scope event type. Every other type in this file
 * belongs to exactly one scope — `tool.call.expired` above is
 * conversation-scoped only, everything else here is run-scoped only. A slot
 * operation can happen either way: idle, straight against the conversation,
 * or mid-run, on the run's own stream (`scope: 'run'` or `'local'` in the
 * payload, see {@link ContextStateFields.scope}). `DurableEvent` is the union
 * that already covers both, so this is typed with that rather than a shape
 * of its own.
 *
 * @stable
 */
export type ContextStateAppendedPayload =
  | StateSetRecorded
  | StateClearRecorded
  | StateAddRecorded
  | StateRemoveRecorded

/**
 * The `context.state.appended` event.
 *
 * @internal
 */
export type ContextStateAppended = DurableEvent<
  typeof CONTEXT_STATE_APPENDED,
  ContextStateAppendedPayload
>

export interface StateSetDenied extends ContextStateFields {
  readonly op: 'state.set'
  readonly member: AttemptedSlotMember
  readonly reason: string
}

export interface StateClearDenied extends ContextStateFields {
  readonly op: 'state.clear'
  readonly reason: string
}

export interface StateAddDenied extends ContextStateFields {
  readonly op: 'state.add'
  readonly key: string
  readonly member: AttemptedSlotMember
  readonly reason: string
}

export interface StateRemoveDenied extends ContextStateFields {
  readonly op: 'state.remove'
  readonly key: string
  readonly reason: string
}

/**
 * Same four shapes as {@link ContextStateAppendedPayload}, plus a `reason`.
 * A `ref` member here is {@link AttemptedSlotMember}, unresolved. Never both
 * appended and denied.
 *
 * @stable
 */
export type ContextStateDeniedPayload =
  | StateSetDenied
  | StateClearDenied
  | StateAddDenied
  | StateRemoveDenied

/**
 * The `context.state.denied` event.
 *
 * @internal
 */
export type ContextStateDenied = DurableEvent<
  typeof CONTEXT_STATE_DENIED,
  ContextStateDeniedPayload
>

/**
 * Separate from {@link RUN_EVENT_VERSIONS}, for the same reason
 * {@link TOOL_CALL_EXPIRED_VERSION} is.
 *
 * @stable
 */
export const CONTEXT_STATE_APPENDED_VERSION = 1
/**
 * The payload version of `context.state.denied`.
 *
 * @stable
 */
export const CONTEXT_STATE_DENIED_VERSION = 1

/**
 * The `context.compacted` event type.
 *
 * @stable
 */
export const CONTEXT_COMPACTED = 'context.compacted'

/**
 * What one compaction produced: an ordered, non-overlapping list of ranges a
 * summary now stands in for. A list rather than one `Substitution`, because
 * a single sub-run's compaction can cover more than one range in one pass.
 *
 * `runId` names the *producing* sub-run — distinct from whatever run's own
 * stream this event lands on, which is always the parent, per
 * `packages/whorl/src/run/compaction.ts`'s `compactRange`. Unlike `context.state.*`,
 * this is run-scoped only: the taxonomy puts every `context.*` type in the
 * run-scoped bucket except the two dual-scope slot types above, and a
 * compaction is always produced inside a run, live, never idle.
 *
 * @stable
 */
export interface ContextCompactedPayload {
  readonly substitutions: readonly Substitution[]
  readonly runId: RunId
}

/**
 * The `context.compacted` event.
 *
 * @stable
 */
export type ContextCompacted = RunScopedEvent<typeof CONTEXT_COMPACTED, ContextCompactedPayload>

/**
 * The payload version of `context.compacted`.
 *
 * @stable
 */
export const CONTEXT_COMPACTED_VERSION = 1

/**
 * Any durable event a run writes.
 *
 * @stable
 */
export type DurableRunEvent =
  | RunStarted
  | RunCompleted
  | RunFailed
  | RunCancelled
  | RunPaused
  | RunRecovered
  | StepStarted
  | StepCompleted
  | StepFailed
  | ContextAssembled
  | ContextCompacted
  | ModelRequestStarted
  | ModelRequestRetried
  | ModelResponseCompleted
  | GuardrailEvaluated
  | ModelResponseFailed
  | ModelRequestAbandoned
  | ToolCallRequested
  | ToolCallAuthorized
  | ToolCallDenied
  | ToolCallStarted
  | ToolCallCompleted
  | ToolCallFailed

/**
 * Any transient event a run writes. Transient events go to live clients only.
 *
 * @stable
 */
export type TransientRunEvent =
  | ModelOutputDelta
  | ModelReasoningDelta
  | ToolArgumentsDelta
  | RunProgress

/**
 * Any event a run writes, durable or transient.
 *
 * @stable
 */
export type RunEvent = DurableRunEvent | TransientRunEvent

/**
 * The type name of any durable event a run writes.
 *
 * @internal
 */
export type DurableRunEventType = DurableRunEvent['type']
/**
 * The type name of any transient event a run writes.
 *
 * @stable
 */
export type TransientRunEventType = TransientRunEvent['type']
/**
 * The type name of any event a run writes.
 *
 * @stable
 */
export type RunEventType = RunEvent['type']

/**
 * The `v` each type writes: its payload's schema version, not the envelope's
 * and not the stream's. Each one bumps on its own, which is why this is a table
 * rather than a single number.
 *
 * @stable
 */
export const RUN_EVENT_VERSIONS: Record<RunEventType, number> = {
  [RUN_STARTED]: 1,
  [RUN_COMPLETED]: 1,
  [RUN_FAILED]: 1,
  [RUN_CANCELLED]: 1,
  [RUN_PAUSED]: 1,
  [RUN_RECOVERED]: 1,
  [STEP_STARTED]: 1,
  [STEP_COMPLETED]: 1,
  [STEP_FAILED]: 1,
  [CONTEXT_ASSEMBLED]: 2,
  [CONTEXT_COMPACTED]: CONTEXT_COMPACTED_VERSION,
  [MODEL_REQUEST_STARTED]: 1,
  [MODEL_REQUEST_RETRIED]: 1,
  [MODEL_RESPONSE_COMPLETED]: 1,
  [GUARDRAIL_EVALUATED]: 1,
  [MODEL_RESPONSE_FAILED]: 1,
  [MODEL_REQUEST_ABANDONED]: 1,
  [MODEL_OUTPUT_DELTA]: 1,
  [MODEL_REASONING_DELTA]: 1,
  [TOOL_CALL_REQUESTED]: 1,
  [TOOL_CALL_AUTHORIZED]: 1,
  [TOOL_CALL_DENIED]: 1,
  [TOOL_CALL_STARTED]: 1,
  [TOOL_CALL_COMPLETED]: 1,
  [TOOL_CALL_FAILED]: 1,
  [TOOL_ARGUMENTS_DELTA]: 1,
  [RUN_PROGRESS]: 1,
}
