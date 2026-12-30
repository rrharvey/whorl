/**
 * One turn: assemble, render, send, append, run whatever tools the answer asked
 * for, and go round again.
 *
 * The order below is not arbitrary and is the thing this file exists to fix.
 *
 * ```
 * decide → render → renderedHash → stage context.assembled → hard-limit check
 *        → over? stage step.failed, flush, stop
 *        → model.request.started ── flush and wait
 *        → send → model.response.completed → message.appended (flushed immediately)
 *        → no calls? step.completed, run.completed, done
 *        → per call: tool.call.requested
 *                  → tool.call.started ── flush and wait, when effectful
 *                  → execute
 *                  → tool.call.completed | .failed → append the tool node
 *        → step.completed → next step
 * ```
 *
 * `context.assembled` is written even when the step then fails the limit. The
 * record of what we tried to send is worth more than the tidiness of not
 * writing one for a failed step — a step that failed for being too big is
 * exactly the case somebody will want to read back.
 *
 * The hard-limit check lives here rather than in the policy because the payload
 * it measures does not exist until the renderer has run, and a loop between
 * measuring and deciding would put a decision back inside the render pass.
 *
 * **One flush matters more than the rest, and everything hangs on it.**
 * Before an effectful tool runs, its `tool.call.started` is written to disk
 * and awaited. A failed flush halts the run rather than executing: an effect
 * with no record of the intent is the one failure resume can never
 * reconcile.
 *
 * The request gets the same treatment for a smaller reason. A request is
 * spend, and spend with no durable record is spend the metrics projection
 * cannot count, so `model.request.started` is on disk before `send` and a
 * failed flush stops the request from going out.
 */

// Every await in this file is inside a loop, and every one of them has to be.
// A step reads the tree the previous step wrote, and a tool call reads the head
// the previous call moved. The rule's suggested fix — collect the promises and
// `Promise.all` them — would run steps against a tree that does not exist yet.
/* oxlint-disable eslint/no-await-in-loop */

import {
  ConversationDeletedError,
  currentPath,
  type ConversationWriter,
  type MessageDraft,
  type MessageNode,
  type ToolCall,
} from '../conversation/index.js'
import {
  runId as toRunId,
  stepId as toStepId,
  toolCallId as toToolCallId,
  ulid,
  type ContentPart,
  type EventId,
  type NodeId,
  type PrincipalId,
  type RunId,
  type ToolCallId,
} from '../events/index.js'
import { type ContentTag } from '../events/tags.js'
import {
  StreamDestroyedError,
  type ConversationScope,
  type LogNotifier,
  type StorageDriver,
} from '../log/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import {
  idempotencyKey,
  type ToolContext,
  type ToolDeclaration,
  type ToolHandler,
  type ToolPathMessage,
  type ToolRegistry,
  type ToolResult,
  type ToolSlotWrite,
} from '../tools/index.js'
import { NO_TOOLS, parseArguments, ToolError } from '../tools/execute.js'
import { toToolResult } from '../tools/result.js'
import type { CommandContext } from '../conversation/index.js'
import {
  compactRange,
  resolveActiveSubstitutions,
  type CompactionOutcome,
  type CompactionRangeRequest,
} from './compaction.js'
import { inlineText, renderedHash, textHash } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_REQUEST_RETRIED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type Deviation,
  type PauseReason,
  type EvalProvenance,
  type Failure,
  type FulfilledBy,
  type ProposalHookVersion,
  type ToolCallBatch,
  type Restated,
  GUARDRAIL_EVALUATED,
} from './events.js'
import type { ToolFulfiller } from './fulfil.js'
import { appendGuardrailNotes, guardrailNoteText, type GuardrailNote } from './guardrail-note.js'
import {
  DEFAULT_MAX_RETRIES,
  GUARDRAIL_FAILED,
  resolveGuardrails,
  type Guardrail,
  type GuardrailInput,
  type GuardrailVerdict,
} from './guardrail.js'
import { createProposalEmitter, NO_HOOKS, type ProposalHookRegistry } from './hook.js'
import { ModelStreamError, type ModelAdapter, type ModelResponse } from './model.js'
import {
  AssemblyError,
  resolveConfig,
  type AssemblyConfig,
  type ResolvedConfig,
  type AssemblyPolicy,
  type PolicyRecipe,
  type PriorStatement,
  type PriorStatements,
} from './policy.js'
import { openProgress, resolversWithProgress, withProgress } from './progress.js'
import {
  mediaWeight,
  type Block,
  type ProviderRequest,
  type Renderer,
  type ModelSettings,
} from './render.js'
import { readRefContent, storeFile, type FileInput } from './media.js'
import {
  checkReply,
  REPLY_INVALID,
  REPLY_NOTE_ID,
  REPLY_REFUSED,
  replyNoteText,
  resolveReplySchema,
  type ReplyOf,
  type ReplySchema,
} from './reply.js'
import { NO_RESOLVERS, type ResolverRegistry } from './resolver.js'
import { resolveTurnSlots } from './slot-assembly.js'
import { applyToolSlotWrites } from './tool-slots.js'
import {
  exceededLimit,
  limitSignal,
  limitTurn,
  MODEL_CALL_TIMEOUT,
  raceLimit,
  raceModelLimit,
  TimeLimitExceeded,
  TOOL_TIMEOUT,
} from './time-limit.js'
import {
  checkSkillTools,
  heldReason,
  LOAD_SKILL_TOOL,
  skillHeldTools,
  type CallableSkills,
  type SkillCatalogEntry,
} from './skills.js'
import {
  resolveStepSettings,
  type ResolvedStepSettings,
  type StepSettingsFunction,
} from './step-settings.js'
import {
  openRun,
  type RunWriter,
  type Staged,
  type StageRefs,
  type TransientSink,
} from './writer.js'

/**
 * What running a turn needs: the driver, the conversation writer, the model,
 * the renderer and the agent's settings.
 *
 * @stable
 */
export interface TurnRequest {
  readonly driver: StorageDriver
  /** Borrowed, never opened here. Opening a second handle would take over from it. */
  readonly conversation: ConversationWriter
  /** `causedBy` is where the chain starts — for a normal turn, the user's message. */
  readonly context: CommandContext
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  /** The model every step calls, unless {@link stepSettings} picks others for that step. */
  readonly model: string
  /** The model settings every step uses, unless {@link stepSettings} picks others for that step. */
  readonly modelSettings: ModelSettings
  /**
   * Picks the model, its settings and the tool choice for one step. Asked once
   * per step, after the hooks and before assembly. Absent means every step
   * runs with `model` and `modelSettings` and says nothing about tool choice.
   *
   * `resumeTurn` asks the same function for the steps after a suspension, with
   * a context rebuilt from the log, so a host passes the same function to both.
   */
  readonly stepSettings?: StepSettingsFunction
  /**
   * The shape every step's reply must take, as JSON, unless
   * {@link stepSettings} sets another for a step. Each renderer sends it with
   * its provider's own field, the step's text reaches clients whole once
   * checked, and the parsed value comes back as `reply`. A reply that misses
   * fails the turn with `reply-invalid`, or `reply-refused` when the model
   * refused. Absent means free text.
   */
  readonly replySchema?: ReplySchema
  /**
   * How many times a run may ask the model to write a reply again after it
   * missed the reply schema, each time with a note that says what was wrong.
   * Defaults to 0, so the first miss fails the turn. A refusal is never
   * retried.
   */
  readonly replyRetries?: number
  readonly assembly: AssemblyConfig
  /**
   * The handlers behind the declarations.
   *
   * When `assembly.tools` is left out, the registry's declarations are what the
   * request offers — which is the shape a host wants nine times in ten. Setting
   * both is for a host that offers a tool it cannot run here, such as a
   * client-side one.
   */
  readonly tools?: ToolRegistry
  /** The run's declared slots, if it has any, and the resolvers their `ref` members need. */
  readonly slots?: {
    readonly declarations: readonly SlotDeclaration[]
    readonly resolvers?: ResolverRegistry
  }
  /** Pre-assembly hooks, run in declared order before every step's `decide`. Defaults to none. */
  readonly hooks?: ProposalHookRegistry
  /**
   * Checks each covered step's final text before the client sees it or the
   * conversation stores it, in the order listed, and writes
   * `guardrail.evaluated` for every check asked. Absent or empty means no step
   * is checked and every text streams as it arrives.
   */
  readonly guardrails?: readonly Guardrail[]
  /** @deprecated Use `guardrails`. A single check is read as a list of one. */
  readonly guardrail?: Guardrail
  /**
   * Decides what each step's request holds. Defaults to `DEFAULT_POLICY`. A
   * replay of a run has to use the policy that ran it, or the rebuilt request
   * will not match the recorded one.
   */
  readonly policy?: AssemblyPolicy
  /**
   * A value from the host for this turn, such as a database handle or the
   * signed-in user's record. Every tool handler, hook and guardrail receives
   * it as `host`. Whorl never writes it to the log, so a resume must pass it
   * again.
   */
  readonly hostContext?: unknown
  /**
   * Answers every tool call in place of the registry, and is what makes this
   * run a replay of a recorded one. Absent for every normal turn.
   *
   * A tool that changes the world cannot run while this is set: the line that
   * calls a handler sits in a branch this one returns before.
   */
  readonly fulfiller?: ToolFulfiller
  /**
   * What this run is an eval of. Its presence is what makes `run.started` say
   * `runKind: 'eval'` — one field rather than two a caller has to keep saying
   * the same thing.
   */
  readonly eval?: EvalProvenance
  /**
   * The name of the agent this run is, written on `run.started`. A run for a
   * conversation bound to another agent is refused before anything is
   * written, with the code `other-agent`. A conversation with no binding takes
   * any agent, because the host decides what an unbound conversation counts as.
   */
  readonly agent?: string
  readonly runId?: RunId
  /** Set on a sub-agent run — a compaction's own summarization turn, from `compactRange`. Absent for a normal turn. */
  readonly parentRunId?: RunId
  /**
   * Write a restated field's full statement to the conversation's blob store
   * when its recorded value is larger than this many bytes. Unset means never,
   * which is what every run got before this existed. A request body a tool's
   * model call sends follows the same cutoff.
   *
   * What it buys is repetition across runs. A pointer amortizes a big value
   * within one run, and no further — its `seq` only means anything inside one
   * stream — so a conversation of many short turns writes the whole system
   * prompt once per turn. Past the cutoff it writes a hash and a uri instead,
   * and the blob is stored once for the conversation however many runs name it.
   *
   * The cost is that reading such a record needs a second fetch, and that the
   * blob lives as long as the conversation does. Below the cutoff nothing
   * changes: the value stays in the event, where one read finds it.
   */
  readonly blobStatementsOver?: number
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly sink?: TransientSink
  /** Poked as the run's events flush, so live readers in this process learn at once. */
  readonly notifier?: LogNotifier
  readonly signal?: AbortSignal
}

/**
 * The part of a turn that describes the agent: who it is, what it calls, what
 * it may do, and what it sees beside the transcript.
 *
 * Every host takes this one shape. `createHttpHost` takes it per agent,
 * `whorl-dev` takes it as `hostOptions`, and `agentRunOptions` in
 * `@rharvey/whorl` builds it from a definition. A host spreads it into
 * `runTurn` or `resumeTurn` and adds what belongs to where it runs, such as
 * the driver, the conversation writer and the command context.
 *
 * @stable
 */
export type AgentRunConfig = Pick<
  TurnRequest,
  | 'agent'
  | 'renderer'
  | 'adapter'
  | 'model'
  | 'modelSettings'
  | 'stepSettings'
  | 'replySchema'
  | 'replyRetries'
  | 'assembly'
  | 'tools'
  | 'slots'
  | 'hooks'
  | 'guardrails'
  | 'guardrail'
  | 'policy'
> & {
  /**
   * The skills a person may call, for the host to list and to load when a
   * message calls one. A turn does not read it. Absent when there are none.
   */
  readonly callableSkills?: CallableSkills
}

/**
 * A turn that ended with an answer at the conversation's new head.
 *
 * @stable
 */
export interface TurnSucceeded<Reply = unknown> {
  readonly status: 'completed'
  readonly runId: RunId
  /** The assistant node of the last step. The conversation head now points at it. */
  readonly head: NodeId
  /** Its `seq` on the conversation stream, which is all read-your-writes needs. */
  readonly seq: number
  /** The last response. The earlier steps' responses are on the log. */
  readonly response: ModelResponse
  /** How many steps ran, counting from 1. */
  readonly stepCount: number
  /**
   * The tool call whose result ended the run. Set when a `ToolResult` carried
   * `endTurn`. Then `head` is an assistant node the host wrote, and `response`
   * is the model response that asked for the call.
   */
  readonly endedBy?: ToolCallId
  /**
   * The reply parsed from JSON, and validated when the reply schema is a
   * Standard Schema, whose output type it takes. Set only when the last step
   * had a reply schema and the model wrote the reply. A turn a tool ended has
   * none.
   */
  readonly reply?: Reply
}

/**
 * A turn that ended without an answer, with the failure code.
 *
 * @stable
 */
export interface TurnFailed {
  readonly status: 'failed'
  readonly runId: RunId
  readonly code: string
  readonly message: string
  /** The partial answer, when there was one and it reached the tree. */
  readonly head?: NodeId
}

/**
 * The run is waiting on a client-side tool's result, or on a person's approval
 * of a call. `run.paused` is durable, so the process may exit here — resume
 * rebuilds this same position from the log.
 *
 * @stable
 */
export interface TurnSuspended {
  readonly status: 'suspended'
  readonly runId: RunId
  readonly toolCallId: ToolCallId
  /** What the run waits for: the client's `result`, or a person's `approval`. */
  readonly waitingFor: PauseReason
  /** The assistant node that requested the call. The conversation head points at it. */
  readonly head: NodeId
}

/**
 * How a turn ended: with an answer, with a failure, or paused for a client-side tool.
 * Switch on `status` to narrow it.
 *
 * @stable
 */
export type TurnResult<Reply = unknown> = TurnSucceeded<Reply> | TurnFailed | TurnSuspended

/**
 * Stable code for every refusal that comes from the conversation being deleted.
 *
 * @internal
 */
export const CONVERSATION_DELETED = 'conversation-deleted'

/**
 * The failure code for a run whose conversation is bound to another agent.
 *
 * @internal
 */
export const OTHER_AGENT = 'other-agent'

/**
 * Whether a run of `agent` may write to this conversation. A run that names no
 * agent, and a conversation with no binding, are never refused.
 *
 * @internal
 */
export function servesConversation(
  agent: string | undefined,
  conversation: { readonly agent: string | undefined },
): boolean {
  return agent === undefined || conversation.agent === undefined || conversation.agent === agent
}

function otherAgentTurn(named: RunId | undefined, bound: string | undefined): TurnFailed {
  return {
    status: 'failed',
    runId: named ?? toRunId(`run_${ulid()}`),
    code: OTHER_AGENT,
    message: `the conversation is bound to the agent ${bound ?? '(none)'}`,
  }
}

/**
 * A turn that was refused before anything opened, because the conversation is
 * deleted.
 *
 * Nothing is written down. There is nowhere to write it — the conversation's
 * stream takes no more events, and a run stream opened to record the refusal
 * would be the very thing the refusal exists to prevent. A run id is minted
 * only if the caller did not name one, so the result has the field its type
 * requires.
 */
function deletedTurn(named: RunId | undefined): TurnFailed {
  return {
    status: 'failed',
    runId: named ?? toRunId(`run_${ulid()}`),
    code: CONVERSATION_DELETED,
    message: 'the conversation was deleted',
  }
}

/** The interrupted assistant node. Partial output the user already read is a fact. */
function interruptedDraft(response: {
  readonly parts: MessageDraft['parts']
  readonly toolCalls?: readonly ToolCall[]
}): MessageDraft {
  return {
    role: 'assistant',
    parts: response.parts,
    interrupted: true,
    ...(response.toolCalls === undefined ? {} : { toolCalls: response.toolCalls }),
  }
}

/**
 * What a tool call resolved to, once it has been written down.
 *
 * Only what the model may read, which is all the `tool` node is built from.
 *
 * @internal
 */
export interface CallOutcome {
  readonly content: string
  readonly isError: boolean
  /** The images and files the result carried, stored when the result is committed. */
  readonly files?: readonly FileInput[]
  /** The answer the result offered to end the turn with. Only a completed call has one. */
  readonly endTurn?: string
  /** The slot writes the result carried, and the completed event they hang off. */
  readonly slots?: {
    readonly writes: readonly ToolSlotWrite[]
    readonly completedEventId: EventId
  }
}

/** The call whose result ends the turn, and the answer it ends it with. */
export interface TurnEnding {
  readonly toolCallId: ToolCallId
  readonly text: string
}

/**
 * Runs steps until the model stops asking for tools.
 *
 * The loop terminates on four things: a response with no calls, a tool result
 * that ends the turn, a failure, or `maxSteps`. A model that keeps calling forever is a real failure mode and the
 * cap is what makes it cost a few dollars rather than a few hundred.
 *
 * @stable
 */
export async function runTurn<Schema extends ReplySchema | undefined = undefined>(
  request: TurnRequest & { readonly replySchema?: Schema },
): Promise<TurnResult<ReplyOf<Schema>>> {
  const policy = request.policy ?? DEFAULT_POLICY
  const registry = request.tools ?? NO_TOOLS
  const config = resolveConfig({
    ...request.assembly,
    tools: request.assembly.tools ?? registry.declarations,
  })
  // Checked before `openRun`, so a bad list fails the call and writes nothing.
  resolveGuardrails(request)
  checkReplySettings(request)
  checkSkillTools(
    config.skills,
    config.tools.map((tool) => tool.name),
  )
  const now = request.now ?? Date.now

  // Before `openRun`, which would mint a fresh run stream under a conversation
  // that is on its way out — and after destruction that stream would be the
  // only thing left, bringing the conversation back into every listing.
  if (request.conversation.deleted) return deletedTurn(request.runId)
  // Before `openRun` too, so a run refused for another agent leaves no stream.
  if (!servesConversation(request.agent, request.conversation)) {
    return otherAgentTurn(request.runId, request.conversation.agent)
  }

  const run = await openRun(request.driver, request.conversation, request.context, {
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    ...(request.parentRunId === undefined ? {} : { parentRunId: request.parentRunId }),
    now,
    ...(request.sink === undefined ? {} : { sink: request.sink }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })

  // The turn's clock starts here, once the run exists, and stops when this
  // call returns, including when the run pauses. A resume starts it again
  // with the time this part used.
  const turnLimit = limitTurn(request.signal, config.turnTimeoutMs, 0)
  const limited = withSignal(request, turnLimit.signal)
  try {
    run.stage(RUN_STARTED, {
      runKind: request.eval === undefined ? 'conversation' : 'eval',
      ...(request.agent === undefined ? {} : { agent: request.agent }),
      ...(request.eval === undefined ? {} : { eval: request.eval }),
    })
    await run.recordStatus('running')
    // The loop parses the reply with the request's own schema, so the value
    // has the type that schema gives it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
    return (await runSteps(run, limited, config, policy, registry, now, {
      stepIndex: 0,
      prior: {},
      head: undefined,
      seq: 0,
      toolCalls: [],
    })) as TurnResult<ReplyOf<Schema>>
  } finally {
    turnLimit.stop()
    await run.close()
  }
}

/**
 * The request with `signal` in place of its own, which the turn's time limit
 * wraps. Left as it was when there is no signal at all.
 *
 * @internal
 */
export function withSignal<Request extends { readonly signal?: AbortSignal }>(
  request: Request,
  signal: AbortSignal | undefined,
): Request {
  return signal === undefined ? request : { ...request, signal }
}

/** Where a step loop begins — step 0 with nothing prior for `runTurn`, mid-run for `resumeTurn`. */
export interface StepLoopStart {
  readonly stepIndex: number
  readonly prior: PriorStatements
  readonly head: NodeId | undefined
  readonly seq: number
  /** The name of every tool call the run asked for before this step, in order. */
  readonly toolCalls: readonly string[]
  /** How many retries each guardrail asked for before this step, by guardrail id. */
  readonly guardrailRetries?: ReadonlyMap<string, number>
  /** The notes those retries left, in the order the guardrails first asked. */
  readonly guardrailNotes?: readonly GuardrailNote[]
  /** How many times the run asked for a reply again after one missed its schema. */
  readonly replyRetries?: number
}

/**
 * Throws a `TypeError` for a turn's reply settings that could never work: a
 * schema with an open object, or a retry count that is not a whole number of
 * 0 or more. Called before anything is written, so a bad setting fails the call.
 *
 * @internal
 */
export function checkReplySettings(
  request: Pick<TurnRequest, 'replySchema' | 'replyRetries'>,
): void {
  if (request.replySchema !== undefined) resolveReplySchema(request.replySchema)
  const max = request.replyRetries
  if (max !== undefined && (!Number.isInteger(max) || max < 0)) {
    throw new TypeError(
      `replyRetries is ${String(max)}, and it must be a whole number of 0 or more`,
    )
  }
}

/**
 * Records a run failure on both entities and makes it durable.
 *
 * Shared by the live loop's per-step `fail` and by `resumeTurn`'s stale-head
 * case, so "what a run failure looks like on the log" has one definition.
 */
export async function failRun(
  run: RunWriter,
  stepIndex: number,
  code: string,
  message: string,
  head?: NodeId,
  retriable?: boolean,
): Promise<TurnFailed> {
  const base = retriable === undefined ? { code, message } : { code, message, retriable }
  run.stage(STEP_FAILED, { ...base, stepIndex })
  const failed = run.stage(RUN_FAILED, base)
  await run.flushThrough(failed.seq)
  await run.recordStatus('finished')
  return {
    status: 'failed',
    runId: run.runId,
    code,
    message,
    ...(head === undefined ? {} : { head }),
  }
}

/**
 * The step loop itself, shared by `runTurn` and `resumeTurn`.
 *
 * Neither opens or closes `run` here — that stays the caller's job, because a
 * resumed run's caller has its own reconciliation to do first and its own
 * reasons to keep the handle open or not after this returns.
 */
export async function runSteps(
  run: RunWriter,
  request: TurnRequest,
  config: ReturnType<typeof resolveConfig>,
  policy: AssemblyPolicy,
  registry: ToolRegistry,
  now: () => number,
  start: StepLoopStart,
): Promise<TurnResult> {
  let stepIndex = start.stepIndex
  const fail = (code: string, message: string, head?: NodeId, retriable?: boolean) =>
    failRun(run, stepIndex, code, message, head, retriable)

  let prior: PriorStatements = start.prior
  let head: NodeId | undefined = start.head
  let seq = start.seq
  let response: ModelResponse | undefined
  const toolCalls: string[] = [...start.toolCalls]
  const guardrails = resolveGuardrails(request)
  // How many retries each guardrail has asked for in this run, and the notes
  // those retries left, by guardrail id. A later note from the same guardrail
  // takes the place of its earlier one.
  const retriesUsed = new Map<string, number>(start.guardrailRetries ?? [])
  const notes = new Map<string, GuardrailNote>(
    (start.guardrailNotes ?? []).map((note) => [note.guardrailId, note]),
  )
  // Counts a retry the loop will run, and keeps its note for every later step.
  const honor = ({ guardrailId, note }: AskedRetry): void => {
    retriesUsed.set(guardrailId, (retriesUsed.get(guardrailId) ?? 0) + 1)
    notes.set(guardrailId, { guardrailId, text: guardrailNoteText(guardrailId, note) })
  }
  // How many times this run asked for a reply again after one missed its
  // schema. The note goes beside the guardrails' notes, under an id no
  // guardrail may use, so a rebuild adds it back from the same record field.
  let replyRetriesUsed = start.replyRetries ?? 0
  const replyRetries = request.replyRetries ?? 0

  for (;;) {
    // A turn that ran out of time while its tools ran stops here, before
    // another step starts, so it writes no step it never ran.
    const outOfTime = exceededLimit(request.signal)
    if (outOfTime !== undefined) return await fail(outOfTime.code, outOfTime.message, head, false)

    if (stepIndex >= config.maxSteps) {
      return await fail(
        'max-steps',
        `the run asked for step ${stepIndex + 1} against a limit of ${config.maxSteps}`,
      )
    }

    const stepId = toStepId(`step_${ulid()}`)
    const refs: StageRefs = { stepId }
    run.stage(STEP_STARTED, { stepIndex }, refs)

    const assembledAt = now()
    const hooks = request.hooks?.hooks ?? NO_HOOKS.hooks
    const resolvers = resolversWithProgress(request.slots?.resolvers ?? NO_RESOLVERS, run, refs)
    const hookDeviations: Deviation[] = []
    const proposalHookVersions: ProposalHookVersion[] = []

    // Captured after the hooks run, not before: a hook's own `appendMessage`
    // (or, from pass 3d on, a compaction it triggers) moves the head, and the
    // model's answer has to be checked against the head the hooks left behind.
    let headBefore: NodeId | undefined
    let decision
    let step: ResolvedStepSettings<ToolDeclaration>
    // The tools a skill holds back on this step, each with the skills that offer it.
    let held: ReadonlyMap<string, readonly string[]> = new Map()
    // Set with the step settings, from the same context: the guardrails that
    // check this step, in the order the host listed them, and the path they
    // would read. A step any of them covers is held back from the client.
    let coveredBy: readonly Guardrail[] = []
    let stepPath: readonly MessageNode[] = []
    try {
      if (hooks.length > 0) {
        const emitter = await createProposalEmitter({
          driver: request.driver,
          conversation: request.conversation,
          run,
          declarations: request.slots?.declarations ?? [],
          resolvers,
          context: request.context,
          host: request.hostContext,
        })
        // Built once per step, from whatever's already open — every hook this
        // step shares the same closure, since none of it varies per hook.
        const compact = (rangeRequest: CompactionRangeRequest): Promise<CompactionOutcome> =>
          compactRange(run, rangeRequest, {
            driver: request.driver,
            conversation: request.conversation,
            context: request.context,
            renderer: request.renderer,
            adapter: request.adapter,
            model: request.model,
            modelSettings: request.modelSettings,
            assembly: request.assembly,
            ...(request.now === undefined ? {} : { now: request.now }),
            ...(request.sink === undefined ? {} : { sink: request.sink }),
            ...(request.signal === undefined ? {} : { signal: request.signal }),
          })
        for (const hook of hooks) {
          const { context: hookContext, emittedEventIds } = emitter.invocation(
            stepIndex,
            assembledAt,
            currentPath(request.conversation.tree),
          )
          try {
            // A hook's writes have to land before the next hook runs against
            // them — the same reason every other await in this file is
            // inside its loop rather than collected and run together.
            // oxlint-disable-next-line eslint/no-await-in-loop
            await withProgress(run, refs, (progress) =>
              hook.run({ ...hookContext, compact, progress }),
            )
          } catch (error) {
            if (hook.bestEffort !== true) {
              throw error instanceof AssemblyError
                ? error
                : new AssemblyError(
                    'proposal-hook-failed',
                    `pre-assembly hook "${hook.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
                  )
            }
            hookDeviations.push({
              kind: 'proposal-hook-skipped',
              hookId: hook.id,
              hookVersion: hook.version,
              reason: error instanceof Error ? error.message : String(error),
            })
          }
          // Outside the try/catch, so it runs whether the hook succeeded or
          // was caught as best-effort — a hook that writes and then throws
          // still has events that need tracing back to it. A non-best-effort
          // throw skips this: it rethrows above, and the step fails before
          // anything here would have been staged anyway.
          proposalHookVersions.push({
            hookId: hook.id,
            hookVersion: hook.version,
            emittedEventIds: [...emittedEventIds],
          })
        }
      }

      headBefore = request.conversation.head
      const slots = await resolveTurnSlots(
        request.slots?.declarations ?? [],
        resolvers,
        request.driver,
        request.conversation,
        run,
      )
      const substitutions = await resolveActiveSubstitutions(
        request.driver,
        request.conversation.scope,
        request.conversation.tree,
        request.conversation.head,
      )
      const path = currentPath(request.conversation.tree)
      // Read before the policy runs, because `decide` never waits on storage.
      const refContent = await readRefContent(request.driver, request.conversation.scope, path)
      // Worked out from the path alone, so a resumed run and a rebuild see
      // the same tools held back that the live step did.
      held = skillHeldTools(config.skills, path, skillLoadLimit(config))
      const offeredTools = config.tools.map((tool) => tool.name).filter((name) => !held.has(name))
      const stepContext = { stepIndex, toolCalls: [...toolCalls], path, offeredTools }
      // Asked after the hooks, so the function sees the path assembly sees.
      step = resolveStepSettings(
        request,
        request.stepSettings?.(stepContext) ?? {},
        config.tools,
        new Set(held.keys()),
      )
      // A guardrail that asked for a retry in this run checks every later step,
      // whatever its `covers` says, so the reply its note asked for is checked.
      coveredBy = guardrails.filter(
        (guardrail) => notes.has(guardrail.id) || (guardrail.covers?.(stepContext) ?? true),
      )
      stepPath = path
      decision = policy.decide(
        {
          path,
          model: step.model,
          providerId: request.adapter.providerId,
          modelSettings: step.modelSettings,
          assembledAt,
          stepIndex,
          slots,
          substitutions,
          refContent,
          prior,
        },
        // The step's own prompt reaches the policy as the config's, so every
        // policy assembles with it and none has to know step settings exist.
        // The step's own tools reach it the same way, so the record states the tools this step
        // offered and a rebuild renders those.
        {
          ...config,
          tools: step.tools,
          ...(step.systemPrompt === undefined ? {} : { systemPrompt: step.systemPrompt }),
        },
      )
    } catch (error) {
      if (!(error instanceof AssemblyError)) throw error
      return await fail(error.code, error.message)
    }

    // A retry's note goes after the blocks the policy chose, as one user block.
    // The policy never sees it, so every policy works with notes unchanged.
    const stepNotes = [...notes.values()]
    const sentBlocks = appendGuardrailNotes(decision.blocks, stepNotes)
    let rendered: ProviderRequest
    try {
      rendered = request.renderer.render({
        model: step.model,
        blocks: sentBlocks,
        modelSettings: step.modelSettings,
        tools: step.tools,
        ...(step.toolChoice === undefined ? {} : { toolChoice: step.toolChoice }),
        ...(step.replySchema === undefined ? {} : { replySchema: step.replySchema.jsonSchema }),
      })
    } catch (error) {
      // A renderer refuses what its provider cannot take, such as a media type,
      // with an `AssemblyError`. The step fails before any call goes out.
      if (!(error instanceof AssemblyError)) throw error
      return await fail(error.code, error.message)
    }

    // Before the event that names them, never after.
    const recorded =
      request.blobStatementsOver === undefined
        ? decision.recipe
        : await blobOversizedStatements(
            decision.recipe,
            request.driver,
            request.conversation.scope,
            request.blobStatementsOver,
          )

    const assembled = run.stage(
      CONTEXT_ASSEMBLED,
      {
        ...recorded,
        // Loop-computed, never seen by `decide`/`replay` — neither changes
        // the rendered bytes, so neither belongs in `AssemblyInput`.
        deviations: [...hookDeviations, ...decision.recipe.deviations],
        // Also loop-written, though this one does change the bytes. It goes
        // from here straight to the renderer and never through the policy,
        // because it changes the request and never the blocks. A rebuild
        // reads it back off this field and hands it to the renderer as it was.
        ...(step.toolChoice === undefined ? {} : { toolChoice: step.toolChoice }),
        // Loop-written too, and it changes the bytes. A rebuild adds the same
        // block from this field.
        ...(stepNotes.length === 0 ? {} : { guardrailNotes: stepNotes }),
        // Loop-written as well, and it changes the bytes. A rebuild hands it
        // back to the renderer from this field.
        ...(step.replySchema === undefined ? {} : { replySchema: step.replySchema.jsonSchema }),
        rendererVersion: rendered.rendererVersion,
        renderedHash: renderedHash(rendered.body),
        ...(proposalHookVersions.length === 0 ? {} : { proposalHookVersions }),
      },
      refs,
    )

    // Whatever this step stated in full, the next one may point back at.
    // The seq is this event's, and the policy is left stateless.
    prior = advance(prior, recorded, assembled.seq, stepIndex)

    // Measured once, against the real limit, on the bytes that would actually
    // go out. There is no second eviction round: a loop between measuring and
    // deciding would put a decision back inside the render pass.
    // A media part's base64 is counted as its stand-in weight, the same way
    // the policy counted it, never by its encoded length.
    const measured = config.estimator.measure(measuredBytes(rendered.body.byteLength, sentBlocks))
    if (measured > config.budgetLimit) {
      return await fail(
        'over-hard-limit',
        `the assembled payload measures ${measured} against a limit of ${config.budgetLimit}`,
      )
    }

    const started = run.stage(
      MODEL_REQUEST_STARTED,
      {
        providerId: rendered.providerId,
        model: rendered.model,
        renderedBytes: rendered.body.byteLength,
      },
      refs,
    )
    // A request is spend, so its record reaches disk before it goes out. A
    // process that dies mid-request then leaves a request that recovery can
    // find and close, and that the metrics projection can count. Without this
    // the record sat in the buffer and died with the process.
    try {
      await run.flushThrough(started.seq)
    } catch {
      return await fail(
        'request-not-durable',
        'the request record could not be made durable, so the request was not sent',
      )
    }

    const covered = coveredBy.length > 0
    // A step with a reply schema is held back too. Its text is checked once
    // the model is done, and a reply that misses never reaches a client.
    const withheld = covered || step.replySchema !== undefined

    // How many attempts the adapter retried before the response events below.
    // The count rides on the closing event so a reader scanning for slow calls
    // sees it without pairing up the retried rows.
    let retries = 0
    const callLimit = limitSignal(
      request.signal,
      config.modelCallTimeoutMs,
      () =>
        new TimeLimitExceeded(
          MODEL_CALL_TIMEOUT,
          `the model request ran past its limit of ${config.modelCallTimeoutMs} ms`,
        ),
    )
    try {
      const sent = request.adapter.send(rendered, {
        onDelta: (delta) => {
          // A checked step's text reaches the client whole, after the check,
          // or the client would read words the check may still take back.
          if (withheld && delta.kind === 'output') return
          run.delta(started.event.id, delta.kind, delta.text, {
            ...refs,
            ...(delta.toolCallId === undefined ? {} : { toolCallId: delta.toolCallId }),
          })
        },
        onRetry: (retry) => {
          retries += 1
          run.stage(
            MODEL_REQUEST_RETRIED,
            {
              attempt: retry.attempt,
              code: retry.code,
              message: retry.message,
              ...(retry.status === undefined ? {} : { status: retry.status }),
              ...(retry.retryAfterMs === undefined ? {} : { retryAfterMs: retry.retryAfterMs }),
              delayMs: retry.delayMs,
            },
            refs,
          )
        },
        ...(callLimit.signal === undefined ? {} : { signal: callLimit.signal }),
      })
      const raced = await raceModelLimit(sent, callLimit.signal)
      if ('exceeded' in raced) {
        // The adapter kept going past the limit and past the grace after it,
        // so whatever it streamed is lost to the record.
        throw new ModelStreamError(
          raced.exceeded.code,
          raced.exceeded.message,
          { parts: [], deltaCount: 0 },
          { retriable: false },
        )
      }
      response = raced.value
    } catch (caught) {
      if (!(caught instanceof ModelStreamError)) throw caught
      // A limit that fired reaches the adapter as a plain abort, which it
      // reports as `cancelled`. The limit's own code says why.
      const limit = exceededLimit(callLimit.signal)
      const error =
        limit === undefined
          ? caught
          : new ModelStreamError(limit.code, limit.message, caught.partial, { retriable: false })
      // On a checked step the user read none of the text, and nothing checked
      // it. The log keeps it tagged `internal`, out of every client's reach,
      // and the conversation gets none of it.
      const partial = withheld ? withheldPartial(error.partial) : error.partial
      run.stage(
        MODEL_RESPONSE_FAILED,
        {
          code: error.code,
          message: error.message,
          retriable: error.retriable,
          parts: partial.parts,
          deltaCount: partial.deltaCount,
          ...(partial.usage === undefined ? {} : { usage: partial.usage }),
          ...(partial.firstTokenAt === undefined ? {} : { firstTokenAt: partial.firstTokenAt }),
          ...(partial.lastTokenAt === undefined ? {} : { lastTokenAt: partial.lastTokenAt }),
          ...(retries === 0 ? {} : { retries }),
        },
        refs,
      )
      // Partial output the user already read is a fact, so it becomes a node
      // and gets flushed immediately, same as a whole answer. Nothing
      // arrived, nothing to record: an empty assistant turn would be a
      // message that never happened. A half-streamed tool call counts as
      // something arriving, which is what leaves the policy an unpaired call
      // to drop.
      const anything =
        (!withheld && partial.parts.length > 0) || (partial.toolCalls?.length ?? 0) > 0
      if (anything) {
        const shown = withheld ? { ...partial, parts: [] } : partial
        const appended = await run.appendMessage(interruptedDraft(shown), headBefore)
        if (appended.ok) head = appended.head
      }
      return await fail(error.code, error.message, head, error.retriable)
    } finally {
      callLimit.stop()
    }

    const calls = response.toolCalls ?? []
    // A step that had to call a tool and did not is not the run's answer. Its
    // text goes on the response record and nowhere else, so the next step is
    // assembled from the same path this one was.
    const missed = calls.length === 0 && step.requireToolCall
    // A step that answers with a reply schema has its text checked here, before
    // anything stores it. Text beside tool calls is not the reply, so it is not.
    const replyCheck =
      missed || calls.length > 0 || step.replySchema === undefined
        ? undefined
        : response.stopReason === 'refusal'
          ? { ok: false as const, problem: 'the model refused to write the reply' }
          : await checkReply(response, step.replySchema)
    const invalid = replyCheck?.ok === false ? replyCheck : undefined
    run.stage(
      MODEL_RESPONSE_COMPLETED,
      {
        stopReason: response.stopReason,
        usage: response.usage,
        deltaCount: response.deltaCount,
        ...(response.firstTokenAt === undefined ? {} : { firstTokenAt: response.firstTokenAt }),
        ...(response.lastTokenAt === undefined ? {} : { lastTokenAt: response.lastTokenAt }),
        ...(retries === 0 ? {} : { retries }),
        ...(missed ? { missedToolCall: { parts: response.parts } } : {}),
        ...(invalid === undefined
          ? {}
          : { invalidReply: { parts: asInternal(response.parts), problem: invalid.problem } }),
      },
      refs,
    )
    if (missed) {
      run.stage(STEP_COMPLETED, { stepIndex }, refs)
      stepIndex += 1
      continue
    }
    if (invalid !== undefined) {
      const refused = response.stopReason === 'refusal'
      if (!refused && replyRetriesUsed < replyRetries && stepIndex + 1 < config.maxSteps) {
        // Like a guardrail's retry: the text stays off the conversation, and
        // the next step is assembled from the same path with the note added.
        replyRetriesUsed += 1
        notes.set(REPLY_NOTE_ID, {
          guardrailId: REPLY_NOTE_ID,
          text: replyNoteText(invalid.problem),
        })
        run.stage(STEP_COMPLETED, { stepIndex }, refs)
        stepIndex += 1
        continue
      }
      return await fail(refused ? REPLY_REFUSED : REPLY_INVALID, invalid.problem)
    }
    let reply = replyCheck

    let judged: Judged = { response, initiator: 'model' }
    if (covered) {
      try {
        const chain = await judgeChain(
          run,
          coveredBy,
          response,
          refs,
          {
            scope: request.conversation.scope,
            runId: run.runId,
            host: request.hostContext,
            stepId,
            stepIndex,
            toolCalls: calls,
            path: stepPath,
          },
          { used: retriesUsed, stepLeft: stepIndex + 1 < config.maxSteps },
          now,
        )
        if ('retry' in chain) {
          // The text stays off the conversation, and the client never saw it,
          // because the step was covered. The next step is assembled from the
          // same path, with the note added after the policy's blocks.
          honor(chain.retry)
          run.stage(STEP_COMPLETED, { stepIndex }, refs)
          stepIndex += 1
          continue
        }
        judged = chain
      } catch (error) {
        if (!(error instanceof GuardrailThrew)) throw error
        return await fail(
          GUARDRAIL_FAILED,
          `the guardrail ${error.guardrailId} threw: ${errorMessage(error.cause)}`,
        )
      }
    }
    response = judged.response
    // A guardrail that replaced or edited the reply wrote new text, so the
    // schema judges that text too. The host's own code broke it, so no retry.
    if (reply !== undefined && judged.initiator === 'system' && step.replySchema !== undefined) {
      reply = await checkReply(response, step.replySchema)
      if (!reply.ok) {
        return await fail(REPLY_INVALID, `after the guardrails, ${reply.problem}`)
      }
    }

    const draft: MessageDraft = {
      role: 'assistant',
      parts: response.parts,
      ...(response.reasoning === undefined ? {} : { reasoning: response.reasoning }),
      ...(calls.length === 0 ? {} : { toolCalls: calls }),
    }
    const appended = await run.appendMessage(draft, headBefore, judged.initiator)
    if (!appended.ok) {
      // Two ways for the answer to have nowhere to go. The user forked while
      // the model was streaming, or the conversation was deleted underneath
      // it. Neither invents regeneration; both record what happened.
      return appended.reason === 'deleted'
        ? await fail(CONVERSATION_DELETED, 'the conversation was deleted while the model answered')
        : await fail('stale-head', 'the head moved while the model was answering')
    }
    head = appended.head
    seq = appended.seq

    if (calls.length === 0) {
      run.stage(STEP_COMPLETED, { stepIndex }, refs)
      const finished = run.stage(RUN_COMPLETED, { stepCount: stepIndex + 1 })
      await run.flushThrough(finished.seq)
      await run.recordStatus('finished')
      return {
        status: 'completed',
        runId: run.runId,
        head,
        seq,
        response,
        stepCount: stepIndex + 1,
        ...(reply?.ok === true ? { reply: reply.value } : {}),
      }
    }

    // The first result in this step that offered to end the turn. Every call
    // still runs, because the model asked for each one and a later turn's
    // transcript needs a result for each.
    let ending: TurnEnding | undefined

    const callOptions = {
      refs,
      stepIndex,
      now,
      tools: config.tools,
      ...(step.named ? { offered: step.tools } : {}),
      ...(held.size === 0 ? {} : { held, skills: config.skills }),
      conversation: request.conversation,
      principal: request.context.principal,
      host: request.hostContext,
      ...(request.fulfiller === undefined ? {} : { fulfiller: request.fulfiller }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(config.toolTimeoutMs === undefined ? {} : { toolTimeoutMs: config.toolTimeoutMs }),
      endingChecked: checksEndings(guardrails),
    }
    const callsDone = await runStepCalls(run, request, registry, calls, callOptions, {
      head,
      seq,
      toolCalls,
      concurrency: config.toolConcurrency,
    })
    if (!('settled' in callsDone)) return callsDone
    head = callsDone.head
    seq = callsDone.seq
    ending = callsDone.ending

    if (ending !== undefined) {
      let checked: EndingOutcome
      try {
        checked = await checkEnding(
          run,
          guardrails,
          ending,
          response,
          refs,
          {
            scope: request.conversation.scope,
            runId: run.runId,
            host: request.hostContext,
            stepId,
            stepIndex,
            path: currentPath(request.conversation.tree),
          },
          { used: retriesUsed, stepLeft: stepIndex + 1 < config.maxSteps },
          now,
        )
      } catch (error) {
        if (!(error instanceof GuardrailThrew)) throw error
        return await fail(
          GUARDRAIL_FAILED,
          `the guardrail ${error.guardrailId} threw: ${errorMessage(error.cause)}`,
          head,
        )
      }
      if ('end' in checked) return await endTurn(run, stepIndex, refs, head, checked.end, response)
      // The checks dropped the ending. The model writes the answer on the next
      // step, from the path that holds every tool result.
      if (checked.retry !== undefined) honor(checked.retry)
    }

    run.stage(STEP_COMPLETED, { stepIndex }, refs)
    stepIndex += 1
  }
}

/**
 * What the guardrails that check endings decided about a tool's offer to end
 * the turn: end with this text, or drop the ending so the model answers on a
 * step of its own. A dropped ending carries the retry the loop should honor,
 * when a check asked for one.
 */
export type EndingOutcome =
  | { readonly end: TurnEnding }
  | { readonly dropped: true; readonly retry?: AskedRetry }

/**
 * Runs the guardrails that set `checksEndTurn` over the text a tool's result
 * offered to end the turn with.
 *
 * The checks run as a chain, as they do on a reply, and each writes
 * `guardrail.evaluated` with `subject: ending` and the call's id. An allow
 * ends the turn with the text, and a replace or an edit with the host's text.
 * A verdict that leaves no text drops the ending. A retry the loop can honor
 * drops it too. With no guardrail that checks endings, the ending stands and
 * no event is written.
 *
 * Throws {@link GuardrailThrew} when a check throws. Shared with `resumeTurn`,
 * so an ending a client's result offered is checked the same way.
 */
export async function checkEnding(
  run: RunWriter,
  guardrails: readonly Guardrail[],
  ending: TurnEnding,
  response: ModelResponse,
  refs: StageRefs,
  input: Pick<GuardrailInput, 'scope' | 'runId' | 'stepId' | 'stepIndex' | 'path' | 'host'>,
  retries: RetryRoom,
  now: () => number,
): Promise<EndingOutcome> {
  const checking = guardrails.filter((guardrail) => guardrail.checksEndTurn === true)
  if (checking.length === 0) return { end: ending }
  const chain = await judgeChain(
    run,
    checking,
    { ...response, parts: [inlineText(ending.text, ['model-output'])] },
    refs,
    { ...input, toolCalls: [], subject: 'ending', fromToolCall: ending.toolCallId },
    retries,
    now,
  )
  if ('retry' in chain) return { dropped: true, retry: chain.retry }
  const text = responseText(chain.response.parts)
  return text === '' ? { dropped: true } : { end: { toolCallId: ending.toolCallId, text } }
}

/**
 * The tags on the text a tool result offers to end the turn with, as
 * `tool.call.completed` carries it. When a guardrail checks endings, the text
 * is `internal` until the checks pass, so a client never reads unchecked text.
 * The answer the user reads is the assistant message the ending becomes.
 */
export function endingTags(checked: boolean): readonly ContentTag[] {
  return checked ? ['internal'] : ['model-output']
}

/** True when any of the guardrails checks the text a tool result offers to end the turn with. */
export function checksEndings(guardrails: readonly Guardrail[]): boolean {
  return guardrails.some((guardrail) => guardrail.checksEndTurn === true)
}

/** The response a step stores and sends, and who wrote its text. */
interface Judged {
  readonly response: ModelResponse
  readonly initiator: 'model' | 'system'
}

/** A thrown value's message, or the value as text when it is not an `Error`. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The response's text: every inline part, joined in order. */
function responseText(parts: readonly ContentPart[]): string {
  return parts.map((part) => (part.kind === 'inline' ? part.data : '')).join('')
}

/** The same parts, tagged so no client is ever sent them. */
function asInternal(parts: readonly ContentPart[]): ContentPart[] {
  return parts.map((part) => ({ ...part, tags: ['internal'] }))
}

function withheldPartial<T extends { readonly parts: readonly ContentPart[] }>(partial: T): T {
  return { ...partial, parts: asInternal(partial.parts) }
}

/** A guardrail's check threw. Carries which guardrail, so the failure can name it. */
export class GuardrailThrew extends Error {
  readonly guardrailId: string
  constructor(guardrailId: string, cause: unknown) {
    super(`the guardrail ${guardrailId} threw`, { cause })
    this.guardrailId = guardrailId
  }
}

/**
 * Asks each guardrail that covers the step, in the order the host listed them,
 * and hands back the response the step stores.
 *
 * Each guardrail judges the text the one before it let through. An allow
 * passes the text on unchanged and an edit passes on the edited text, so a
 * later check judges what would be sent. A replace ends the chain, because the
 * host wrote that text. A throw ends it too, and goes on up. A guardrail after
 * the one that ended the chain is never asked and writes nothing. When an edit
 * leaves no text, the guardrails after it have nothing to judge and write
 * nothing either.
 *
 * The stored text is the host's, appended with `initiator: system`, when any
 * guardrail replaced or edited it.
 */
async function judgeChain(
  run: RunWriter,
  guardrails: readonly Guardrail[],
  response: ModelResponse,
  refs: StageRefs,
  input: Omit<GuardrailInput, 'text' | 'retriesUsed' | 'progress'>,
  retries: RetryRoom,
  now: () => number,
): Promise<Judged | { readonly retry: AskedRetry }> {
  let judged: Judged = { response, initiator: 'model' }
  for (const guardrail of guardrails) {
    let next: JudgeOutcome
    try {
      next = await judge(run, guardrail, judged.response, refs, input, retries, now)
    } catch (error) {
      throw new GuardrailThrew(guardrail.id, error)
    }
    if ('retry' in next) return next
    judged = {
      response: next.judged.response,
      initiator: judged.initiator === 'system' ? 'system' : next.judged.initiator,
    }
    if (next.final) break
  }
  return judged
}

/** Whether a retry can be honored on this step: the retries each guardrail used, and room for one more step. */
export interface RetryRoom {
  readonly used: ReadonlyMap<string, number>
  readonly stepLeft: boolean
}

/** A retry the loop will honor: which guardrail asked, and its note as written. */
export interface AskedRetry {
  readonly guardrailId: string
  readonly note: string
}

/** What one check decided: a stored response and whether the chain ends, or a retry. */
type JudgeOutcome =
  | { readonly judged: Judged; readonly final: boolean }
  | { readonly retry: AskedRetry }

/**
 * Runs one guardrail over one step's text, writes `guardrail.evaluated`, and
 * hands back the response the step stores and whether the chain ends here, or
 * the retry the loop should run.
 *
 * A step with no text has nothing to judge, so it is stored as it came and no
 * event is written. On a replace or an edit the stored text is the verdict's,
 * appended with `initiator: system`, because host code wrote it. The text the
 * check was handed stays on the event, tagged `internal`.
 *
 * A retry ends the chain when the loop can honor it. When it cannot, because
 * the step asked for tools, the guardrail used its retries, or the run has no
 * step left, the guardrail's fallback is its verdict, and the chain goes on as
 * it would after that verdict. Either way the event records the retry and what
 * became of it.
 *
 * A check that throws still writes the event, with the verdict `error`, so the
 * log shows the check ran and what it was given. The error then goes on up and
 * the caller fails the step.
 */
async function judge(
  run: RunWriter,
  guardrail: Guardrail,
  response: ModelResponse,
  refs: StageRefs,
  input: Omit<GuardrailInput, 'text' | 'retriesUsed' | 'progress'>,
  retries: RetryRoom,
  now: () => number,
): Promise<JudgeOutcome> {
  const text = responseText(response.parts)
  if (text === '') return { judged: { response, initiator: 'model' }, final: true }
  const head = input.path.at(-1)
  const base = {
    guardrailId: guardrail.id,
    guardrailVersion: guardrail.version,
    stepIndex: input.stepIndex,
    ...(input.subject === 'ending' ? { subject: 'ending' as const } : {}),
    ...(input.fromToolCall === undefined ? {} : { fromToolCall: input.fromToolCall }),
    ...(head === undefined ? {} : { headNodeId: head.nodeId }),
    ...(input.toolCalls.length === 0
      ? {}
      : { toolCallIds: input.toolCalls.map((call) => call.toolCallId) }),
  }
  const retriesUsed = retries.used.get(guardrail.id) ?? 0
  const startedAt = now()
  let verdict: GuardrailVerdict
  try {
    verdict = await withProgress(run, refs, (progress) =>
      guardrail.check({ subject: 'reply', ...input, text, retriesUsed, progress }),
    )
  } catch (error) {
    run.stage(
      GUARDRAIL_EVALUATED,
      {
        ...base,
        verdict: 'error',
        withheld: inlineText(text, ['internal']),
        durationMs: now() - startedAt,
      },
      refs,
    )
    throw error
  }
  const durationMs = now() - startedAt
  if (verdict.verdict === 'allow') {
    run.stage(GUARDRAIL_EVALUATED, { ...base, verdict: 'allow', durationMs }, refs)
    return { judged: { response, initiator: 'model' }, final: false }
  }
  const reasons =
    verdict.reasons === undefined || verdict.reasons.length === 0
      ? {}
      : { reasons: [...verdict.reasons] }

  if (verdict.verdict === 'retry') {
    const maxRetries = guardrail.maxRetries ?? DEFAULT_MAX_RETRIES
    const fallbackReason =
      input.toolCalls.length > 0
        ? ('tool-calls' as const)
        : retriesUsed >= maxRetries
          ? ('limit' as const)
          : !retries.stepLeft
            ? ('max-steps' as const)
            : undefined
    const retried = {
      ...base,
      verdict: 'retry' as const,
      ...reasons,
      withheld: inlineText(text, ['internal']),
      note: inlineText(verdict.note, ['internal']),
      durationMs,
    }
    if (fallbackReason === undefined) {
      run.stage(
        GUARDRAIL_EVALUATED,
        { ...retried, retry: { outcome: 'retried', retriesUsed, maxRetries } },
        refs,
      )
      return { retry: { guardrailId: guardrail.id, note: verdict.note } }
    }
    const fallback = verdict.fallback
    run.stage(
      GUARDRAIL_EVALUATED,
      {
        ...retried,
        retry: {
          outcome: 'fallback',
          retriesUsed,
          maxRetries,
          fallbackReason,
          applied: fallback.verdict,
        },
      },
      refs,
    )
    if (fallback.verdict === 'allow') {
      return { judged: { response, initiator: 'model' }, final: false }
    }
    return {
      judged: { response: withText(response, fallback.text), initiator: 'system' },
      final: fallback.verdict === 'replace',
    }
  }

  run.stage(
    GUARDRAIL_EVALUATED,
    {
      ...base,
      verdict: verdict.verdict,
      ...reasons,
      withheld: inlineText(text, ['internal']),
      durationMs,
    },
    refs,
  )
  return {
    judged: { response: withText(response, verdict.text), initiator: 'system' },
    final: verdict.verdict === 'replace',
  }
}

/** The response with its text swapped for the host's. An empty text leaves no text part. */
function withText(response: ModelResponse, text: string): ModelResponse {
  const parts = text === '' ? [] : [inlineText(text, ['model-output'])]
  return { ...response, parts }
}

/**
 * Ends the run with an answer a tool's result supplied, and no model step.
 *
 * The answer becomes an assistant node under `head`, naming the call in
 * `fromToolCall`, and it flushes at once like any answer the user will see.
 * Then the step and the run close the way a model's final answer closes them,
 * and `run.completed` names the call. The step that ran the tools is the last
 * step, so `stepCount` counts no step without a model call, and `maxSteps`
 * never sees a step that was not taken.
 *
 * Shared with `resumeTurn`, so a run that ends on a client's result writes the
 * same events as one that ends on a local handler's.
 */
export async function endTurn(
  run: RunWriter,
  stepIndex: number,
  refs: StageRefs,
  head: NodeId,
  ending: TurnEnding,
  response: ModelResponse,
): Promise<TurnSucceeded<never> | TurnFailed> {
  // Tagged as model output, though no model wrote it. A tag says what the
  // content is for, and this is the answer the user reads, so it goes to the
  // same readers a model's answer would. Who wrote it is said twice instead:
  // `fromToolCall` on the node, and `initiator: system` on the envelope.
  const appended = await run.appendMessage(
    {
      role: 'assistant',
      parts: [inlineText(ending.text, ['model-output'])],
      fromToolCall: ending.toolCallId,
    },
    head,
    'system',
  )
  if (!appended.ok) {
    return appended.reason === 'deleted'
      ? await failRun(
          run,
          stepIndex,
          CONVERSATION_DELETED,
          'the conversation was deleted before the answer was written',
          head,
        )
      : await failRun(
          run,
          stepIndex,
          'stale-head',
          'the head moved before the answer was written',
          head,
        )
  }
  run.stage(STEP_COMPLETED, { stepIndex }, refs)
  const finished = run.stage(RUN_COMPLETED, {
    stepCount: stepIndex + 1,
    endedBy: ending.toolCallId,
  })
  await run.flushThrough(finished.seq)
  await run.recordStatus('finished')
  return {
    status: 'completed',
    runId: run.runId,
    head: appended.head,
    seq: appended.seq,
    response,
    stepCount: stepIndex + 1,
    endedBy: ending.toolCallId,
  }
}

/** The restated fields a recipe may carry. A new one is an entry here, not new tracking code. */
/** Every field the recipe restates, which is every field `advance` has to track. */
const RESTATED_FIELDS = ['systemPrompt', 'tools', 'slots', 'skills'] as const

/**
 * Moves a full statement's value into the conversation's blob store when it is
 * bigger than the host's cutoff, leaving a hash and a uri on the record.
 *
 * Here rather than in `decide`, for two reasons that point the same way. Writing
 * a blob is asynchronous and `decide` is not. And where a value is kept changes
 * nothing about the bytes sent to the provider, so it is not an assembly
 * decision at all — which is also why no recipe field records the cutoff. A
 * reader either finds the value or finds a uri, and both are full statements.
 *
 * The blob holds `JSON.stringify(value)` and is addressed by the hash of those
 * bytes, one rule for every field. The field's own hash rides along unchanged,
 * so a later pointer checks against it with nothing fetched.
 *
 * **The blob is written before the event that names it.** A crash the other way
 * round leaves a record pointing at content that does not exist. This way round
 * leaves a blob nothing references, which the conversation's deletion collects.
 *
 * A conversation destroyed since this run's last flush makes `putBlob` refuse.
 * The value then stays in the event, which is an honest record either way, and
 * the step carries on to fail where the loop already knows how — at the append,
 * as `conversation-deleted`. Adding a second way to report the same fact from
 * here would be a worse answer than reusing the one that exists. Any other
 * driver error is a real failure and still propagates.
 */
async function blobOversizedStatements(
  recipe: PolicyRecipe,
  driver: StorageDriver,
  scope: ConversationScope,
  cutoff: number,
): Promise<PolicyRecipe> {
  const moved: Record<string, Restated<unknown>> = {}
  for (const field of RESTATED_FIELDS) {
    const statement = recipe[field]
    // `'value' in` rather than `hasValue`, for the reason `advance` gives: the
    // fields carry different value types and there is no one `T`.
    if (statement === undefined || !('value' in statement)) continue
    const json = JSON.stringify(statement.value)
    const bytes = new TextEncoder().encode(json)
    if (bytes.byteLength <= cutoff) continue
    // Sequentially, and only for the fields actually over the cutoff — usually
    // none, and at most four.
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const uri = await driver.putBlob(scope, { hash: textHash(json), bytes })
      moved[field] = { hash: statement.hash, uri }
    } catch (error) {
      if (!(error instanceof StreamDestroyedError)) throw error
      return recipe
    }
  }
  return Object.keys(moved).length === 0 ? recipe : { ...recipe, ...moved }
}

/**
 * The last full statement of every restated field, after the recipe just
 * staged.
 *
 * Field-agnostic on purpose: the hash rides the full statement, so this never
 * has to know how any field is hashed — it only looks for a `value` and copies
 * the hash beside it.
 */
export function advance(
  prior: PriorStatements,
  recipe: PolicyRecipe,
  seq: number,
  stepIndex: number,
): PriorStatements {
  const next: { -readonly [K in keyof PriorStatements]: PriorStatement } = { ...prior }
  for (const field of RESTATED_FIELDS) {
    const restated = recipe[field]
    // A blob-backed statement counts, the same as an inline one: a pointer may
    // name either. Written out rather than calling `isStated`, because across
    // two fields the value types differ and there is no one `T` to name — and
    // `hash` is on every side of the shape anyway.
    if (restated !== undefined && ('value' in restated || 'uri' in restated)) {
      next[field] = { hash: restated.hash, seq, stepIndex }
    }
  }
  return next
}

/**
 * Where a step's calls start: the head and position to append under, the
 * names of the calls the run asked for so far, which this adds to, and how
 * many read-only calls may run at once.
 *
 * @internal
 */
export interface StepCallsStart {
  readonly head: NodeId
  readonly seq: number
  readonly toolCalls: string[]
  readonly concurrency: number
}

/**
 * How a step's calls ended: every one settled, with the head after the last
 * result and the first ending a result offered, or the run stopped on one.
 *
 * @internal
 */
export type StepCallsOutcome =
  | {
      readonly settled: true
      readonly head: NodeId
      readonly seq: number
      readonly ending: TurnEnding | undefined
    }
  | TurnSuspended
  | TurnFailed

/**
 * Runs a step's tool calls and appends each result, in the model's order.
 *
 * The live loop runs every call a response asked for. `resumeTurn` runs the
 * calls after the one the run paused on, so a step that paused finishes the
 * way it would have without the pause. A call that pauses again stops here
 * and leaves the calls after it for the next resume.
 *
 * @internal
 */
export async function runStepCalls(
  run: RunWriter,
  request: TurnRequest,
  registry: ToolRegistry,
  calls: readonly ToolCall[],
  callOptions: Omit<CallOptions, 'head'>,
  start: StepCallsStart,
): Promise<StepCallsOutcome> {
  let { head, seq } = start
  const { toolCalls } = start
  const { refs, stepIndex } = callOptions
  let ending: TurnEnding | undefined
  const fail = (code: string, message: string, at?: NodeId): Promise<TurnFailed> =>
    failRun(run, stepIndex, code, message, at)

  // In the order the model asked. Calls in a row whose tools set
  // `concurrent` run together, and every other call runs alone, after the
  // one before it finished. Either way the results reach the conversation in
  // the model's order, so the transcript reads the same.
  const groups = groupCalls(run.runId, registry, calls, callOptions, start.concurrency)
  for (const group of groups) {
    const settled: (readonly [ToolCall, CallOutcome])[] = []
    if ('batch' in group) {
      for (const member of group.batch) toolCalls.push(member.call.name)
      const outcomes = await runBatch(run, group.batch, callOptions, start.concurrency)
      for (const [index, member] of group.batch.entries()) {
        const outcome = outcomes[index]
        if (outcome !== undefined) settled.push([member.call, outcome])
      }
    } else {
      const { alone: call } = group
      // Counted as the call is requested, which is when `tool.call.requested`
      // is staged. That is the event `resumeTurn` counts, so the two agree on
      // a step whose calls a suspension cut short.
      toolCalls.push(call.name)
      const outcome = await runCall(run, registry, call, { ...callOptions, head })
      if (outcome === undefined) {
        return await fail(
          'intent-not-durable',
          `the intent record for tool call ${call.toolCallId} could not be made durable, so it was not run`,
          head,
        )
      }
      if ('suspended' in outcome) {
        return {
          status: 'suspended',
          runId: run.runId,
          toolCallId: call.toolCallId,
          waitingFor: outcome.waitingFor,
          head,
        }
      }
      settled.push([call, outcome])
    }
    for (const [call, outcome] of settled) {
      const committed = await commitCall(run, request, refs, call.toolCallId, outcome, head)
      if (!committed.ok) return await fail(committed.code, committed.message, committed.head)
      head = committed.head
      seq = committed.seq
      if (ending === undefined && outcome.endTurn !== undefined) {
        ending = { toolCallId: call.toolCallId, text: outcome.endTurn }
      }
    }
  }

  return { settled: true, head, seq, ending }
}

/**
 * What every stage of a call reads about the step that asked for it.
 *
 * @internal
 */
export interface CallOptions {
  readonly refs: StageRefs
  readonly stepIndex: number
  readonly now: () => number
  readonly tools: readonly ToolDeclaration[]
  /**
   * The tools the step that asked for this call offered, when its settings named them. A call to
   * any other is denied. Absent when the step offered every tool the run has.
   */
  readonly offered?: readonly ToolDeclaration[]
  /**
   * The tools a skill held back on the step that asked for this call, each
   * with the skills that offer it. A denied call to one names those skills,
   * so the model knows what to load.
   */
  readonly held?: ReadonlyMap<string, readonly string[]>
  /** The agent's skills, set with `held`, to say which of them the model can load itself. */
  readonly skills?: readonly SkillCatalogEntry[]
  /** The conversation head before this call runs. `run.paused` records it, if this one suspends. */
  readonly head: NodeId
  /** Where a handler's scope and path come from. Read only when a handler runs. */
  readonly conversation: ConversationWriter
  /** The principal of the command that started or resumed the run, handed to the handler. */
  readonly principal: PrincipalId
  /** Set on a replay. Answers the call itself, so no handler is reached and none is needed. */
  readonly fulfiller?: ToolFulfiller
  readonly signal?: AbortSignal
  /** The agent's limit on one call, for a tool that sets no `timeoutMs` of its own. */
  readonly toolTimeoutMs?: number
  /** A guardrail checks endings, so an ending's text goes on the event tagged `internal`. */
  readonly endingChecked: boolean
  /** The host's value for this turn, handed to the handler as `host`. */
  readonly host: unknown
}

/** The run suspended on this call. It never ran here. */
interface CallSuspended {
  readonly suspended: true
  readonly waitingFor: PauseReason
}

/**
 * The whole lifecycle of one call, from intent to outcome.
 *
 * Four stages, each its own function. {@link resolveCall} finds the tool and
 * parses the arguments, {@link executeCall} runs the handler,
 * {@link settleCall} writes the outcome down, and {@link commitCall} appends
 * the `tool` node and applies the slot writes. This function runs the first
 * three and the caller runs the fourth.
 *
 * Returns `undefined` for the one case the caller must halt on: a write to
 * disk that must not be skipped — the intent record for an effectful tool,
 * or for a suspending one, or `run.paused` itself — failed to be made
 * durable. Everything else has an outcome or a suspension, because
 * everything else is something the model or a resuming client should see: an
 * unknown tool, an unregistered one, unparsable arguments, and a tool that
 * threw are all answers.
 *
 * A fulfiller, when the caller gave one, answers instead of the registry. It
 * sits after the two denials, because both are the framework deciding about
 * this run's own configuration and the model's own output — decisions worth
 * re-making rather than reading back.
 */
async function runCall(
  run: RunWriter,
  registry: ToolRegistry,
  call: ToolCall,
  options: CallOptions,
): Promise<CallOutcome | CallSuspended | undefined> {
  const refs: StageRefs = { ...options.refs, toolCallId: call.toolCallId }

  run.stage(TOOL_CALL_REQUESTED, { name: call.name, arguments: call.arguments }, refs)

  const resolved = resolveCall(run.runId, registry, call, options)
  if ('denied' in resolved) return deny(run, refs, resolved.denied.code, resolved.denied.message)
  const { declared, handler, key } = resolved
  const { fulfiller } = options

  if (fulfiller !== undefined) {
    // The intent record says what the declaration says *today*, not what it
    // said when the answer being replayed was recorded. That looks like a bug
    // and is not: the question a replay asks is what this build would do.
    if (!(await beginCall(run, refs, declared, key))) return undefined
    const at = options.now()
    const fulfilment = await fulfiller.fulfil({
      toolCallId: call.toolCallId,
      name: call.name,
      arguments: resolved.args,
      raw: call.arguments,
      declaration: declared,
      stepIndex: options.stepIndex,
      idempotencyKey: key,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    // `system`: nothing ran here and no client sent anything back. The fixture
    // block, when there is one, names the recorded call that answered.
    const fulfilledBy: FulfilledBy = {
      kind: 'system',
      ...(fulfilment.fixture === undefined ? {} : { fixture: fulfilment.fixture }),
    }
    // `durationMs` here is how long the fulfiller took, not how long the
    // recorded tool took. Nothing on a replayed run measures a real tool.
    const executed: Executed = {
      outcome:
        fulfilment.kind === 'result'
          ? { result: fulfilment.result }
          : { failure: fulfilment.failure },
      durationMs: options.now() - at,
    }
    return settleCall(run, refs, call.name, executed, options.endingChecked, fulfilledBy)
  }

  if (handler === undefined) {
    if (declared.clientSide !== true) {
      // The host declared this tool and never registered a handler for it.
      // A silent pause here would wait out the suspension timeout for a
      // client that was never going to answer — loud is correct.
      return deny(
        run,
        refs,
        'unregistered-tool',
        `${call.name} is declared but no handler is registered for it`,
      )
    }
    return suspend(run, refs, call.toolCallId, declared, options)
  }

  if (handler.needsApproval !== undefined && handler.needsApproval !== false) {
    const asked = await asksApproval(run.runId, handler, call, resolved, options)
    if (asked === true) return pauseForApproval(run, refs, call.toolCallId, options)
    if (asked !== false) return failCall(run, refs, call.name, asked, 0)
    run.stage(TOOL_CALL_AUTHORIZED, { decidedBy: 'policy' }, refs)
  }

  if (!(await beginCall(run, refs, declared, key))) return undefined

  // Only reached with no fulfiller — the fulfiller branch above returns. That
  // is what makes "a tool that changes the world never runs under a replay"
  // a fact about the control flow rather than a rule to remember.
  const executed = await executeCall(run, refs, handler, call, resolved, options)
  return settleCall(run, refs, call.name, executed, options.endingChecked)
}

/**
 * A call the framework can hand to a tool: its declaration, its handler when
 * one is registered, the parsed arguments, and its idempotency key.
 */
interface ResolvedCall {
  readonly declared: ToolDeclaration
  readonly handler: ToolHandler | undefined
  readonly args: Record<string, unknown>
  readonly key: string
}

/** Why the framework refused a call before anything ran. */
interface CallDenial {
  readonly denied: { readonly code: string; readonly message: string }
}

/**
 * The first stage of a call: finds its declaration and handler, checks that
 * the step offered it, and parses its arguments. Stages nothing, so a caller
 * can ask before deciding how to run the call.
 */
function resolveCall(
  runId: RunId,
  registry: ToolRegistry,
  call: ToolCall,
  options: Pick<CallOptions, 'tools' | 'offered' | 'held' | 'skills' | 'stepIndex'>,
): ResolvedCall | CallDenial {
  const handler = registry.get(call.name)
  const declared = handler?.declaration ?? options.tools.find((tool) => tool.name === call.name)
  if (declared === undefined) {
    // A denial, not a failure. Nothing ran, and the framework is the one
    // that said no. The model still gets told, because a model that
    // invented a tool name can correct itself if it hears about it.
    return { denied: { code: 'unknown-tool', message: `no tool named ${call.name} is declared` } }
  }
  if (options.offered !== undefined && !options.offered.some((tool) => tool.name === call.name)) {
    // Declared for the run, but this step left it out, so the model had no
    // business asking for it. Denied the same way, so the model hears of it.
    const skills = options.held?.get(call.name)
    return {
      denied: {
        code: 'tool-not-offered',
        message:
          skills === undefined
            ? `${call.name} is not offered on this step`
            : `${call.name} ${heldReason(skills, options.skills ?? [])}`,
      },
    }
  }

  const parsed = parseArguments(argumentsText(call))
  if (!parsed.ok) {
    return {
      denied: {
        code: 'unparsable-arguments',
        message: `the arguments are not a JSON object: ${parsed.reason}`,
      },
    }
  }

  const key = idempotencyKey({ runId, stepIndex: options.stepIndex, toolCallId: call.toolCallId })
  return { declared, handler, args: parsed.value, key }
}

/** What a handler or a fulfiller answered, and how long it took. */
interface Executed {
  readonly outcome: { readonly result: ToolResult } | { readonly failure: Failure }
  readonly durationMs: number
}

/**
 * The second stage of a call: runs the handler and times it. A handler that
 * throws becomes a failure, so this never throws itself. `refs` names the call,
 * for the progress its handler sends.
 */
async function executeCall(
  run: RunWriter,
  refs: StageRefs,
  handler: ToolHandler,
  call: ToolCall,
  resolved: ResolvedCall,
  options: Omit<CallOptions, 'head'>,
  path?: readonly ToolPathMessage[],
): Promise<Executed> {
  const at = options.now()
  const limitMs = handler.timeoutMs ?? options.toolTimeoutMs
  const callLimit = limitSignal(
    options.signal,
    limitMs,
    () =>
      new TimeLimitExceeded(
        TOOL_TIMEOUT,
        `the call to ${call.name} ran past its limit of ${limitMs} ms`,
      ),
  )
  const progress = openProgress(run, refs)
  let outcome: Executed['outcome']
  try {
    // Started inside an async function, so a handler that throws before it
    // returns a promise still lands in the catch below.
    const running = (async () =>
      await handler.run(resolved.args, {
        toolCallId: call.toolCallId,
        idempotencyKey: resolved.key,
        ...(callLimit.signal === undefined ? {} : { signal: callLimit.signal }),
        ...whoseCall(run.runId, options, path),
        progress: progress.send,
      }))()
    const raced = await raceLimit(running, callLimit.signal)
    outcome =
      'exceeded' in raced
        ? { failure: timedOut(handler, raced.exceeded) }
        : { result: toToolResult(call.name, raced.value) }
  } catch (error) {
    // A handler that honors its signal throws an abort error of its own when
    // a limit fires. The limit's code says why, not the handler's error.
    const limit = exceededLimit(callLimit.signal)
    if (limit !== undefined) {
      outcome = { failure: timedOut(handler, limit) }
    } else {
      const code = error instanceof ToolError ? error.code : 'tool-failed'
      const message = error instanceof Error ? error.message : String(error)
      outcome = {
        failure: {
          code,
          message,
          ...(error instanceof ToolError ? { retriable: error.retriable } : {}),
        },
      }
    }
  } finally {
    progress.end()
    callLimit.stop()
  }
  return { outcome, durationMs: options.now() - at }
}

/**
 * The failure a call records when a time limit stopped it: the call's own
 * limit or the turn's. An effectful call may have changed something before
 * it was stopped, so its message tells the model to check before it calls
 * again.
 */
function timedOut(handler: ToolHandler, limit: TimeLimitExceeded): Failure {
  const message = handler.declaration.effectful
    ? `${limit.message}. It may still have finished, so check before calling it again`
    : limit.message
  return { code: limit.code, message, retriable: false }
}

/**
 * The third stage of a call: stages `tool.call.completed` or
 * `tool.call.failed` and returns what the model will read. `fulfilledBy` is
 * set on a replayed call. A live result is fulfilled by the tool, and a live
 * failure leaves the field out.
 */
function settleCall(
  run: RunWriter,
  refs: StageRefs,
  name: string,
  executed: Executed,
  endingChecked: boolean,
  fulfilledBy?: FulfilledBy,
): CallOutcome {
  const { outcome, durationMs } = executed
  return 'failure' in outcome
    ? failCall(run, refs, name, outcome.failure, durationMs, fulfilledBy)
    : complete(
        run,
        refs,
        name,
        outcome.result,
        durationMs,
        fulfilledBy ?? { kind: 'tool' },
        endingChecked,
      )
}

/** A call in a batch: resolved, with the handler that will run it. */
interface BatchMember {
  readonly call: ToolCall
  readonly resolved: ResolvedCall
  readonly handler: ToolHandler
}

/** One call that runs alone, or two or more that run together. */
type CallGroup = { readonly alone: ToolCall } | { readonly batch: readonly BatchMember[] }

/**
 * Splits a step's calls into the groups they run in, in the model's order.
 *
 * Calls in a row join one batch when each of them would reach a handler that
 * declares `effectful: false` and `concurrent: true`. A call the framework
 * would deny, a client-side call, an effectful call, and a call to a tool
 * without `concurrent` each run alone and end the batch before them. A batch
 * of one is a call that runs alone. Under a fulfiller nothing is batched,
 * because a replay answers from a record and has nothing to gain. A
 * `concurrency` of 1 batches nothing either.
 */
function groupCalls(
  runId: RunId,
  registry: ToolRegistry,
  calls: readonly ToolCall[],
  options: Pick<CallOptions, 'tools' | 'offered' | 'held' | 'skills' | 'stepIndex' | 'fulfiller'>,
  concurrency: number,
): CallGroup[] {
  if (options.fulfiller !== undefined || concurrency < 2) {
    return calls.map((call) => ({ alone: call }))
  }
  const groups: CallGroup[] = []
  let pending: BatchMember[] = []
  const close = (): void => {
    const [only] = pending
    if (pending.length > 1) groups.push({ batch: pending })
    else if (only !== undefined) groups.push({ alone: only.call })
    pending = []
  }
  for (const call of calls) {
    const resolved = resolveCall(runId, registry, call, options)
    const member = 'denied' in resolved ? undefined : batchMember(call, resolved)
    if (member === undefined) {
      close()
      groups.push({ alone: call })
    } else {
      pending.push(member)
    }
  }
  close()
  return groups
}

/** The call as a batch member, or `undefined` when its tool may not run beside others. */
function batchMember(call: ToolCall, resolved: ResolvedCall): BatchMember | undefined {
  const { declared, handler } = resolved
  if (handler === undefined || declared.effectful || declared.clientSide === true) return undefined
  // A call that may stop to ask a person runs alone, so a pause never leaves
  // calls beside it half done.
  if (handler.needsApproval !== undefined && handler.needsApproval !== false) return undefined
  if (declared.concurrent !== true) return undefined
  return { call, resolved, handler }
}

/**
 * Runs a batch of read-only calls at the same time, at most `concurrency` at
 * once, and settles them in the model's order.
 *
 * Every `tool.call.requested` is staged first. Each call then stages its
 * `tool.call.started` when it gets a place, so a call that waited is timed from
 * when its handler began. Every handler reads the path from before the batch.
 * The outcomes are staged once every handler has finished, in the order the
 * model asked, so a call that finished early is still written after the calls
 * before it. A read-only call needs no flush before it runs, so nothing here
 * waits on the disk.
 */
async function runBatch(
  run: RunWriter,
  members: readonly BatchMember[],
  options: Omit<CallOptions, 'head'>,
  concurrency: number,
): Promise<CallOutcome[]> {
  const batch: ToolCallBatch = {
    toolCallIds: members.map((member) => member.call.toolCallId),
    concurrency,
  }
  const refsOf = (member: BatchMember): StageRefs => ({
    ...options.refs,
    toolCallId: member.call.toolCallId,
  })
  for (const member of members) {
    run.stage(
      TOOL_CALL_REQUESTED,
      { name: member.call.name, arguments: member.call.arguments },
      refsOf(member),
    )
  }
  const path = currentPath(options.conversation.tree).map(toPathMessage)
  const executed: Executed[] = []
  let taken = 0
  // Each worker takes the next call in the model's order, so the calls start
  // in that order too, and a worker that finishes picks up the next waiting one.
  const work = async (): Promise<void> => {
    while (taken < members.length) {
      const index = taken
      taken += 1
      const member = members[index]
      if (member === undefined) return
      const { resolved } = member
      stageStarted(run, refsOf(member), resolved.declared, resolved.key, batch)
      executed[index] = await executeCall(
        run,
        refsOf(member),
        member.handler,
        member.call,
        resolved,
        options,
        path,
      )
    }
  }
  // `executeCall` turns a handler's throw into a failure, so a rejection here
  // is the framework's own. Every worker is awaited before it is thrown, so no
  // handler is still running once the run has failed.
  const workers = Array.from({ length: Math.min(concurrency, members.length) }, work)
  for (const result of await Promise.allSettled(workers)) {
    if (result.status === 'rejected') throw result.reason
  }
  return members.map((member, index) => {
    const done = executed[index]
    if (done === undefined) throw new Error(`tool call ${member.call.toolCallId} never ran`)
    return settleCall(run, refsOf(member), member.call.name, done, options.endingChecked)
  })
}

/** A commit that could not finish, with the head the run fails at. */
interface CommitFailed {
  readonly ok: false
  readonly code: string
  readonly message: string
  readonly head: NodeId | undefined
}

/**
 * The last stage of a call: appends its `tool` node under `head`, then
 * applies the slot writes its result carried. A deleted conversation, a head
 * that moved, and a slot write that failed each come back as a failure for the
 * caller to end the run with.
 *
 * @internal
 */
export async function commitCall(
  run: RunWriter,
  request: TurnRequest,
  refs: StageRefs,
  toolCallId: ToolCallId,
  outcome: CallOutcome,
  head: NodeId | undefined,
): Promise<{ readonly ok: true; readonly head: NodeId; readonly seq: number } | CommitFailed> {
  const deleted = 'the conversation was deleted while a tool was running'
  // Each file's blob is written before the node that names it.
  const files = await Promise.all(
    (outcome.files ?? []).map((file) =>
      storeFile(request.driver, request.conversation.scope, file, ['tool-io']),
    ),
  )
  const result = await run.appendMessage(
    {
      role: 'tool',
      parts: [inlineText(outcome.content, ['tool-io']), ...files],
      toolCallId,
      ...(outcome.isError ? { isError: true } : {}),
    },
    head,
  )
  if (!result.ok) {
    return result.reason === 'deleted'
      ? { ok: false, code: CONVERSATION_DELETED, message: deleted, head }
      : { ok: false, code: 'stale-head', message: 'the head moved while a tool was running', head }
  }
  if (outcome.slots !== undefined) {
    try {
      await applyToolSlotWrites(outcome.slots.writes, {
        driver: request.driver,
        conversation: request.conversation,
        run,
        declarations: request.slots?.declarations ?? [],
        // The step alone, not the call: the call has its result by now, so a
        // client no longer shows it and would show none of what this sends.
        resolvers: resolversWithProgress(
          request.slots?.resolvers ?? NO_RESOLVERS,
          run,
          refs.stepId === undefined ? {} : { stepId: refs.stepId },
        ),
        context: request.context,
        refs: { ...refs, toolCallId },
        completedEventId: outcome.slots.completedEventId,
      })
    } catch (error) {
      if (error instanceof ConversationDeletedError) {
        return { ok: false, code: CONVERSATION_DELETED, message: deleted, head: result.head }
      }
      return {
        ok: false,
        code: 'slot-write-failed',
        message: `a slot write from tool call ${toolCallId} failed: ${errorMessage(error)}`,
        head: result.head,
      }
    }
  }
  return { ok: true, head: result.head, seq: result.seq }
}

/**
 * The part of a handler's context that says whose turn this is.
 *
 * Built fresh for every call that reaches a handler. The scope is copied so a
 * handler holds plain values. The path is copied node by node, so a handler
 * that writes to what it was given cannot change the tree the next step is
 * assembled from. A call that runs alone reads the path when it starts, after
 * the calls before it in the step appended their results. A call in a batch is
 * handed the path from before the batch, because the results of the calls
 * beside it are not in the conversation yet.
 */
function whoseCall(
  runId: RunId,
  options: Omit<CallOptions, 'head'>,
  path?: readonly ToolPathMessage[],
): Pick<ToolContext, 'scope' | 'runId' | 'stepIndex' | 'principal' | 'path' | 'host'> {
  const { tenantId, conversationId } = options.conversation.scope
  return {
    scope: { tenantId, conversationId },
    runId,
    stepIndex: options.stepIndex,
    principal: options.principal,
    host: options.host,
    path: path ?? currentPath(options.conversation.tree).map(toPathMessage),
  }
}

/** One tree node as a handler sees it: a copy of the fields `ToolPathMessage` names, and no others. */
function toPathMessage(node: MessageNode): ToolPathMessage {
  const message: {
    -readonly [K in keyof ToolPathMessage]: ToolPathMessage[K]
  } = { nodeId: node.nodeId, role: node.role, parts: node.parts }
  if (node.skills !== undefined) message.skills = node.skills
  if (node.toolCalls !== undefined) {
    message.toolCalls = node.toolCalls.map(({ toolCallId, name }) => ({ toolCallId, name }))
  }
  if (node.toolCallId !== undefined) message.toolCallId = node.toolCallId
  if (node.isError !== undefined) message.isError = node.isError
  return message
}

/**
 * The intent record: what is about to run, under which key, and what the
 * declaration promised about retrying it.
 *
 * One definition, used by every path that writes one, so a replayed call and a
 * live one cannot record the fact differently.
 */
function stageStarted(
  run: RunWriter,
  refs: StageRefs,
  declaration: ToolDeclaration,
  key: string,
  batch?: ToolCallBatch,
): Staged {
  const effectful = declaration.effectful
  return run.stage(
    TOOL_CALL_STARTED,
    {
      name: declaration.name,
      idempotencyKey: key,
      effectful,
      honorsIdempotencyKey: effectful ? declaration.honorsIdempotencyKey : false,
      ...(batch === undefined ? {} : { batch }),
    },
    refs,
  )
}

/**
 * Writes the intent record and, for a tool that changes the world, makes it
 * durable before anything is allowed to happen. `false` means that write
 * failed and the call must not go ahead.
 *
 * **This is the barrier.** An effect with no record that it was attempted is
 * the one thing resume can never reconcile, so the intent reaches disk first
 * and a flush that fails stops the run instead. A replayed call crosses it
 * too: same event, same fsync, whether or not anything is going to run.
 */
async function beginCall(
  run: RunWriter,
  refs: StageRefs,
  declaration: ToolDeclaration,
  key: string,
): Promise<boolean> {
  const started = stageStarted(run, refs, declaration, key)
  if (!declaration.effectful) return true
  try {
    await run.flushThrough(started.seq)
  } catch {
    return false
  }
  return true
}

/** The arguments as text, which is what the model produced and what parses. */
function argumentsText(call: ToolCall): string {
  return call.arguments.kind === 'inline' ? call.arguments.data : ''
}

/**
 * Hands a call to a client. `tool.call.started` and `run.paused` both flush
 * to disk immediately, no exceptions: a suspending `tool.call.started`
 * always flushes regardless of the tool's `effectful` declaration, and
 * everything through `run.paused` flushes before the process may exit —
 * resume rebuilds this position from the log alone.
 */
async function suspend(
  run: RunWriter,
  refs: StageRefs,
  toolCallId: ToolCallId,
  declaration: ToolDeclaration,
  options: CallOptions,
): Promise<CallSuspended | undefined> {
  const key = idempotencyKey({
    runId: run.runId,
    stepIndex: options.stepIndex,
    toolCallId,
  })
  const started = stageStarted(run, refs, declaration, key)
  try {
    await run.flushThrough(started.seq)
  } catch {
    return undefined
  }

  const paused = run.stage(
    RUN_PAUSED,
    { stepIndex: options.stepIndex, head: options.head, waitingFor: 'result' },
    refs,
  )
  try {
    await run.flushThrough(paused.seq)
  } catch {
    return undefined
  }
  await run.recordStatus('paused', toolCallId, 'result')

  return { suspended: true, waitingFor: 'result' }
}

/**
 * Whether this call must wait for a person: `true` or `false` from the
 * tool's rule, or the failure the call ends with when the rule threw.
 */
async function asksApproval(
  runId: RunId,
  handler: ToolHandler,
  call: ToolCall,
  resolved: ResolvedCall,
  options: Omit<CallOptions, 'head'>,
): Promise<boolean | Failure> {
  const rule = handler.needsApproval
  if (typeof rule !== 'function') return rule === true
  try {
    return await rule(resolved.args, {
      toolCallId: call.toolCallId,
      idempotencyKey: resolved.key,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...whoseCall(runId, options),
      // The call has not started, so there is no progress to tell anyone about.
      progress: () => {},
    })
  } catch (error) {
    return {
      code: 'approval-check-failed',
      message: `the approval check for ${call.name} threw: ${errorMessage(error)}`,
    }
  }
}

/**
 * Stops the run until a person decides on this call. Nothing has started, so
 * no `tool.call.started` is written: `run.paused` names the call, and flushes
 * before the process may exit, because resume rebuilds this position from the
 * log alone.
 */
async function pauseForApproval(
  run: RunWriter,
  refs: StageRefs,
  toolCallId: ToolCallId,
  options: CallOptions,
): Promise<CallSuspended | undefined> {
  const paused = run.stage(
    RUN_PAUSED,
    { stepIndex: options.stepIndex, head: options.head, waitingFor: 'approval' },
    refs,
  )
  try {
    await run.flushThrough(paused.seq)
  } catch {
    return undefined
  }
  await run.recordStatus('paused', toolCallId, 'approval')
  return { suspended: true, waitingFor: 'approval' }
}

/**
 * A person's answer to a call that waited for approval.
 *
 * @stable
 */
export interface ToolCallDecision {
  /** `true` runs the call. `false` declines it, and the model reads that it was declined. */
  readonly approved: boolean
  /** Why the person declined. The model reads it in the call's error result. */
  readonly reason?: string
}

/** The code `tool.call.denied` carries when a person declined the call. */
const DECLINED = 'declined'

/**
 * Settles a call that waited for approval, once the decision is in.
 *
 * A no writes `tool.call.denied` with code `declined`. A yes writes
 * `tool.call.authorized` as `human`, then runs the call the way the loop runs
 * any other: the intent record first for an effectful tool, then the handler,
 * then the outcome. `undefined` means the intent record could not be made
 * durable, and the caller must stop.
 *
 * @internal
 */
export async function settleDecision(
  run: RunWriter,
  registry: ToolRegistry,
  call: ToolCall,
  decision: ToolCallDecision,
  options: Omit<CallOptions, 'offered' | 'held' | 'skills' | 'fulfiller'>,
): Promise<CallOutcome | undefined> {
  const refs: StageRefs = { ...options.refs, toolCallId: call.toolCallId }
  if (!decision.approved) {
    const reason = decision.reason?.trim()
    return deny(
      run,
      refs,
      DECLINED,
      reason === undefined || reason === ''
        ? `a person declined this call to ${call.name}`
        : `a person declined this call to ${call.name}, and said: ${reason}`,
    )
  }
  run.stage(TOOL_CALL_AUTHORIZED, { decidedBy: 'human' }, refs)
  // The step offered this tool when the model asked for it, so only what can
  // have changed since is checked again: the tool is still registered, and
  // the arguments still parse.
  const resolved = resolveCall(run.runId, registry, call, options)
  if ('denied' in resolved) return deny(run, refs, resolved.denied.code, resolved.denied.message)
  const { declared, handler, key } = resolved
  if (handler === undefined) {
    return deny(
      run,
      refs,
      'unregistered-tool',
      `${call.name} is declared but no handler is registered for it`,
    )
  }
  if (!(await beginCall(run, refs, declared, key))) return undefined
  const executed = await executeCall(run, refs, handler, call, resolved, options)
  return settleCall(run, refs, call.name, executed, options.endingChecked)
}

function deny(run: RunWriter, refs: StageRefs, code: string, message: string): CallOutcome {
  run.stage(TOOL_CALL_DENIED, { code, message }, refs)
  return { content: `${code}: ${message}`, isError: true }
}

/** The tool answered, and the answer is written down. */
function complete(
  run: RunWriter,
  refs: StageRefs,
  name: string,
  result: ToolResult,
  durationMs: number,
  fulfilledBy: FulfilledBy,
  endingChecked: boolean,
): CallOutcome {
  const isError = result.isError ?? false
  const ending = result.endTurn?.text
  const writes = result.slots === undefined || result.slots.length === 0 ? undefined : result.slots
  const staged = run.stage(
    TOOL_CALL_COMPLETED,
    {
      name,
      result: inlineText(result.content, ['tool-io']),
      isError,
      durationMs,
      fulfilledBy,
      ...(ending === undefined ? {} : { endTurn: inlineText(ending, endingTags(endingChecked)) }),
      ...(writes === undefined ? {} : { slots: writes.map((write) => withoutSecret(run, write)) }),
    },
    refs,
  )
  const files = result.files === undefined || result.files.length === 0 ? undefined : result.files
  return {
    content: result.content,
    isError,
    ...(files === undefined ? {} : { files }),
    ...(ending === undefined ? {} : { endTurn: ending }),
    ...(writes === undefined ? {} : { slots: { writes, completedEventId: staged.event.id } }),
  }
}

/** A slot write with a secret value swapped for its proof, for the completed event. */
function withoutSecret(run: RunWriter, write: ToolSlotWrite): ToolSlotWrite {
  if (write.op !== 'state.set' && write.op !== 'state.add') return write
  if (write.member.kind !== 'value') return write
  return { ...write, member: { kind: 'value', value: run.dropIfSecret(write.member.value) } }
}

/**
 * The call never produced a result, and the model is told so.
 *
 * The failure becomes a `tool` node too: a model left with a call and no
 * result cannot recover, and the transcript would be one a provider refuses.
 * `fulfilledBy` is only set on a replayed failure — a tool that really failed
 * here leaves it out, the way every failure written before the field existed
 * does.
 */
function failCall(
  run: RunWriter,
  refs: StageRefs,
  name: string,
  failure: Failure,
  durationMs: number,
  fulfilledBy?: FulfilledBy,
): CallOutcome {
  run.stage(
    TOOL_CALL_FAILED,
    {
      name,
      code: failure.code,
      message: failure.message,
      ...(failure.retriable === undefined ? {} : { retriable: failure.retriable }),
      durationMs,
      ...(fulfilledBy === undefined ? {} : { fulfilledBy }),
    },
    refs,
  )
  return { content: `${failure.code}: ${failure.message}`, isError: true }
}

/** Re-exported so a host can mint a call id for a tool it drives itself. */
export { toToolCallId as toolCallId }
export type { ToolCallId, ToolHandler }

/**
 * How many skill loads stay kept, which is how many keep their skill's tools
 * on offer. Every load counts when there is no limit, which only a host that
 * built its own `load_skill` can arrange.
 *
 * @internal
 */
export function skillLoadLimit(config: Pick<ResolvedConfig, 'keepNewestResults'>): number {
  return config.keepNewestResults.get(LOAD_SKILL_TOOL) ?? Number.POSITIVE_INFINITY
}

/**
 * The request's size for the budget: its bytes, with each media part's base64
 * swapped for that part's stand-in weight.
 */
function measuredBytes(bodyBytes: number, blocks: readonly Block[]): number {
  let bytes = bodyBytes
  for (const block of blocks) {
    for (const part of block.parts) {
      if (part.kind === 'media') bytes += mediaWeight(part) - part.data.length
    }
  }
  return Math.max(bytes, 0)
}
