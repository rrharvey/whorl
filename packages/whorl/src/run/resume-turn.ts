/**
 * Resuming a run that suspended on a client-side tool, or on a call that
 * waited for a person's approval.
 *
 * Symmetric with `runTurn` in one sense and not in another. Both share
 * `runSteps` for "assemble, send, append, loop" — that code must not drift
 * between a first call and a continued one. But nothing here retries a local
 * handler: a client-side call has none, so resolving it is submitting a
 * result, not re-executing anything. An approved call is the one case that
 * runs a handler here, and it runs for the first time.
 *
 * Order matters. Validation — is this run paused, on this call, still within
 * its timeout — happens before `openRun`, so a resume attempt that turns out
 * to be wrong (a stale toolCallId, an already-expired call) never bumps the
 * run stream's epoch. Only a resume that is actually going to proceed takes over
 * a zombie.
 */

import { currentPath, pathTo, type MessageNode, type ToolCall } from '../conversation/index.js'
import {
  stepId as toStepId,
  type DurableEvent,
  type NodeId,
  type RunId,
  type StepId,
  type ToolCallId,
} from '../events/index.js'
import type { StreamId } from '../log/index.js'
import type { ToolDeclaration, ToolRegistry, ToolResult } from '../tools/index.js'
import { inlineText } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  CONTEXT_ASSEMBLED,
  GUARDRAIL_EVALUATED,
  MODEL_RESPONSE_COMPLETED,
  STEP_COMPLETED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_REQUESTED,
  type ModelResponseCompletedPayload,
} from './events.js'
import { expireSuspension, expiryMessage, isExpired, measureSuspension } from './expire.js'
import {
  advance,
  CONVERSATION_DELETED,
  OTHER_AGENT,
  servesConversation,
  checkEnding,
  checkReplySettings,
  checksEndings,
  endingTags,
  endTurn,
  errorMessage,
  failRun,
  GuardrailThrew,
  runSteps,
  type EndingOutcome,
  type TurnFailed,
  type TurnRequest,
  type TurnEnding,
  type TurnResult,
  commitCall,
  runStepCalls,
  settleDecision,
  skillLoadLimit,
  type ToolCallDecision,
  withSignal,
} from './loop.js'
import { limitTurn, workingTimeMs } from './time-limit.js'
import type { ModelResponse } from './model.js'
import { NO_TOOLS } from '../tools/execute.js'
import { GUARDRAIL_FAILED, resolveGuardrails } from './guardrail.js'
import { guardrailNoteText, type GuardrailNote } from './guardrail-note.js'
import {
  resolveConfig,
  type AssemblyPolicy,
  type PolicyRecipe,
  type PriorStatements,
} from './policy.js'
import { readStream } from './read.js'
import type { ReplyOf, ReplySchema } from './reply.js'
import { checkSkillTools, skillHeldTools } from './skills.js'
import { reconcile } from './resume.js'
import { openRun, type RunWriter, type StageRefs } from './writer.js'
import type { Guardrail } from './guardrail.js'

/**
 * Everything `runTurn` takes, minus the two fields resuming makes required or
 * meaningless: `runId` (there is no "mint one" case here) and `eval` (what the
 * run is an eval of was written down when it started, and `run.started` is not
 * written again).
 *
 * `fulfiller` does carry over, and has to: a resumed run takes more steps, and
 * a tool call on one of those steps is answered the same way as a call on any
 * other step.
 *
 * @stable
 */
export interface ResumeTurnRequest extends Omit<TurnRequest, 'runId' | 'eval'> {
  /** The run to resume. */
  readonly runId: RunId
  /** The suspended call this answers. */
  readonly toolCallId: ToolCallId
  /**
   * What the client got back, for a run that waits for a client-side tool's
   * result. `isError` covers a refusal — that is a completion, not a failure.
   * Give this or {@link decision}, never both.
   *
   * A client cannot write slots, so the result has no `slots`. A slot's
   * permissions are checked against who chose the change, and a client
   * answering for the model is neither the model nor the host.
   */
  readonly result?: Omit<ToolResult, 'slots'>
  /**
   * A person's answer, for a run that waits for approval of a call. A yes
   * runs the call here, and a no hands the model an error result that says
   * the call was declined. Give this or {@link result}, never both.
   */
  readonly decision?: ToolCallDecision
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Refolds `prior` from a run's own `context.assembled` events — purely from
 * the log, the way resume rebuilds everything else here.
 *
 * Shares `advance` with the live loop rather than a second copy: two
 * definitions of "which fields are restated and how a pointer is built" is
 * exactly the drift the log is supposed to make impossible.
 */
function priorFrom(events: readonly DurableEvent[]): PriorStatements {
  let prior: PriorStatements = {}
  for (const event of events) {
    if (event.type !== CONTEXT_ASSEMBLED) continue
    if (!isRecord(event.payload) || typeof event.payload['stepIndex'] !== 'number') continue
    // Our own writer produced this payload; `advance` only reads the two
    // restated fields it names and does nothing when either is absent.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = event.payload as unknown as PolicyRecipe
    prior = advance(prior, recipe, event.seq, event.payload['stepIndex'])
  }
  return prior
}

/**
 * The name of every tool call the run asked for, in the order its
 * `tool.call.requested` events were written.
 *
 * This is what the live loop hands a step-settings function as `toolCalls`.
 * The live loop counts a call at the moment it stages that same event, so a
 * resumed run asks the function with the list the live run would have used.
 */
function toolCallsFrom(events: readonly DurableEvent[]): readonly string[] {
  const names: string[] = []
  for (const event of events) {
    if (event.type !== TOOL_CALL_REQUESTED) continue
    if (!isRecord(event.payload) || typeof event.payload['name'] !== 'string') continue
    names.push(event.payload['name'])
  }
  return names
}

/**
 * The retries each guardrail asked for in the run so far, and the notes they
 * left, read off the run's log.
 *
 * A retry can come before a step that pauses for a client-side tool. The
 * retried step may call a tool, and the notes have to stay in the requests
 * after the resume, as they would have in a run that never paused. The paused
 * step's `context.assembled` states every note in force, in the text it sent.
 * No retry can come after that record, because a step that asks for a tool
 * never retries. The counts come from the `guardrail.evaluated` events that
 * retried.
 */
function guardrailRetriesFrom(events: readonly DurableEvent[]): {
  readonly used: ReadonlyMap<string, number>
  readonly notes: readonly GuardrailNote[]
} {
  const used = new Map<string, number>()
  let notes: readonly GuardrailNote[] = []
  for (const event of events) {
    if (!isRecord(event.payload)) continue
    if (event.type === CONTEXT_ASSEMBLED) {
      notes = notesIn(event.payload['guardrailNotes'])
      continue
    }
    if (event.type !== GUARDRAIL_EVALUATED) continue
    const { guardrailId, retry } = event.payload
    if (typeof guardrailId !== 'string' || !isRecord(retry) || retry['outcome'] !== 'retried') {
      continue
    }
    used.set(guardrailId, (used.get(guardrailId) ?? 0) + 1)
  }
  return { used, notes }
}

/**
 * How many times the run asked for a reply again after one missed its schema.
 * Every miss before a pause was retried, because a miss the run could not
 * retry failed it, so each `invalidReply` on the log counts.
 */
function replyRetriesFrom(events: readonly DurableEvent[]): number {
  return events.filter(
    (event) =>
      event.type === MODEL_RESPONSE_COMPLETED &&
      isRecord(event.payload) &&
      event.payload['invalidReply'] !== undefined,
  ).length
}

/** The notes a `context.assembled` states, skipping any entry without both fields. */
function notesIn(value: unknown): readonly GuardrailNote[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry['guardrailId'] === 'string' && typeof entry['text'] === 'string'
      ? [{ guardrailId: entry['guardrailId'], text: entry['text'] }]
      : [],
  )
}

/**
 * The first answer offered to end the turn in the paused step, by a call that
 * completed before the suspension. `undefined` when none did.
 *
 * Read off the log, because the process that ran those calls may be gone. Only
 * an inline text part counts, which is the only kind the loop writes.
 */
function earlierEnding(
  events: readonly DurableEvent[],
  stepId: StepId | undefined,
): TurnEnding | undefined {
  if (stepId === undefined) return undefined
  for (const event of events) {
    if (event.type !== TOOL_CALL_COMPLETED || event.stepId !== stepId) continue
    if (event.toolCallId === undefined || !isRecord(event.payload)) continue
    const part = event.payload['endTurn']
    if (!isRecord(part) || part['kind'] !== 'inline' || typeof part['data'] !== 'string') continue
    return { toolCallId: event.toolCallId, text: part['data'] }
  }
  return undefined
}

/**
 * The step's model response, rebuilt from the log and the tree.
 *
 * Only a run that ends here needs it, because `TurnSucceeded` hands back the
 * last response. The counts and the stop reason come off the step's
 * `model.response.completed`. The parts and the calls come off the assistant
 * node that asked for the step's calls.
 */
function stepResponse(
  events: readonly DurableEvent[],
  stepId: StepId | undefined,
  node: MessageNode | undefined,
): ModelResponse {
  const recorded = events.find(
    (event) => event.type === MODEL_RESPONSE_COMPLETED && event.stepId === stepId,
  )
  // Our own writer produced this payload.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const payload = recorded?.payload as ModelResponseCompletedPayload | undefined
  return {
    parts: node?.parts ?? [],
    ...(node?.toolCalls === undefined ? {} : { toolCalls: node.toolCalls }),
    ...(node?.reasoning === undefined ? {} : { reasoning: node.reasoning }),
    stopReason: payload?.stopReason ?? 'tool-use',
    usage: payload?.usage ?? { normalized: { inputTokens: 0, outputTokens: 0 }, provider: null },
    deltaCount: payload?.deltaCount ?? 0,
    ...(payload?.firstTokenAt === undefined ? {} : { firstTokenAt: payload.firstTokenAt }),
    ...(payload?.lastTokenAt === undefined ? {} : { lastTokenAt: payload.lastTokenAt }),
  }
}

/**
 * The call a paused run waits on, the calls its step asked for after it, and
 * the assistant node that asked for them all, found by walking up from the
 * paused head.
 */
function askedCall(
  nodes: ReadonlyMap<NodeId, MessageNode>,
  from: NodeId,
  toolCallId: ToolCallId,
):
  | { readonly call: ToolCall; readonly rest: readonly ToolCall[]; readonly node: MessageNode }
  | undefined {
  let node = nodes.get(from)
  while (node !== undefined) {
    const calls = node.toolCalls ?? []
    const index = calls.findIndex((asked) => asked.toolCallId === toolCallId)
    const call = calls[index]
    if (call !== undefined) return { call, rest: calls.slice(index + 1), node }
    node = node.parentNodeId === undefined ? undefined : nodes.get(node.parentNodeId)
  }
  return undefined
}

/**
 * The tools the paused step offered, from the tool names its
 * `context.assembled` recorded. `undefined` when that record cannot be read,
 * and then the calls after the paused one are checked against every tool.
 */
function offeredIn(
  events: readonly DurableEvent[],
  stepId: StepId | undefined,
  tools: readonly ToolDeclaration[],
): readonly ToolDeclaration[] | undefined {
  if (stepId === undefined) return undefined
  const assembled = events.find(
    (event) => event.type === CONTEXT_ASSEMBLED && event.stepId === stepId,
  )
  if (assembled === undefined || !isRecord(assembled.payload)) return undefined
  const versions = assembled.payload['toolSchemaVersions']
  if (!Array.isArray(versions)) return undefined
  // Each entry is `name@schemaVersion`, and a name never holds an `@`.
  const names = new Set(
    versions.flatMap((entry: unknown) =>
      typeof entry === 'string' ? [entry.slice(0, entry.lastIndexOf('@'))] : [],
    ),
  )
  return tools.filter((tool) => names.has(tool.name))
}

/**
 * Answers a suspended call and, if the run has more to do, continues it — the
 * same step loop `runTurn` runs, picked up mid-run.
 *
 * A run waiting for a client-side tool takes a `result`. A run waiting for
 * approval takes a `decision`, and a yes runs the call before the run goes on.
 *
 * Throws a `StaleEpochError` when another process has taken the conversation
 * over. If that happened before the resume, the answer is not used and the run
 * still waits for it, so open the conversation again and resume once more.
 *
 * @stable
 */
export async function resumeTurn<Schema extends ReplySchema | undefined = undefined>(
  request: ResumeTurnRequest & { readonly replySchema?: Schema },
): Promise<TurnResult<ReplyOf<Schema>>> {
  const policy = request.policy ?? DEFAULT_POLICY
  const registry = request.tools ?? NO_TOOLS
  const config = resolveConfig({
    ...request.assembly,
    tools: request.assembly.tools ?? registry.declarations,
  })
  // Checked here, before the run is touched, so a bad list fails the call and
  // leaves the run as it was.
  const guardrails = resolveGuardrails(request)
  checkReplySettings(request)
  checkSkillTools(
    config.skills,
    config.tools.map((tool) => tool.name),
  )
  const now = request.now ?? Date.now

  const fail = (code: string, message: string): TurnFailed => ({
    status: 'failed',
    runId: request.runId,
    code,
    message,
  })

  // The run may have paused in another process, or another process may have
  // written since. Everything below is judged on the conversation as it is now.
  await request.conversation.catchUp(request.driver)

  // Everything else this function validates comes off the run stream, which
  // says nothing about whether the conversation still exists. So this check has
  // to be its own, and it comes first: a resume that proceeded would open the
  // run stream again and write to a conversation that is on its way out.
  if (request.conversation.deleted) {
    return fail(CONVERSATION_DELETED, 'the conversation was deleted')
  }
  if ((request.result === undefined) === (request.decision === undefined)) {
    return fail('bad-answer', 'a resume carries a result or a decision, and only one of them')
  }
  // Plain JavaScript can still hand one over, so it is refused here too.
  if (
    request.result !== undefined &&
    'slots' in request.result &&
    request.result.slots !== undefined
  ) {
    return fail('client-slot-writes', 'a client-side tool result cannot write slots')
  }
  if (!servesConversation(request.agent, request.conversation)) {
    return fail(
      OTHER_AGENT,
      `the conversation is bound to the agent ${request.conversation.agent ?? '(none)'}`,
    )
  }

  const stream: StreamId & { readonly runId: RunId } = {
    scope: 'run',
    tenantId: request.conversation.scope.tenantId,
    conversationId: request.conversation.scope.conversationId,
    runId: request.runId,
  }
  const events = await readStream(request.driver, stream)
  const state = reconcile(request.runId, events)

  if (state.pausedToolCallId === undefined || state.pausedHead === undefined) {
    return fail('not-paused', `run ${request.runId} is not suspended on any call`)
  }
  if (state.pausedToolCallId !== request.toolCallId) {
    return fail(
      'wrong-call',
      `run ${request.runId} is suspended on ${state.pausedToolCallId}, not ${request.toolCallId}`,
    )
  }

  const waitingFor = state.pausedFor ?? 'result'
  if (waitingFor === 'approval' && request.decision === undefined) {
    return fail(
      'wrong-answer',
      `run ${request.runId} waits for a decision on ${request.toolCallId}, not a result`,
    )
  }
  if (waitingFor === 'result' && request.result === undefined) {
    return fail(
      'wrong-answer',
      `run ${request.runId} waits for the result of ${request.toolCallId}, not a decision`,
    )
  }

  const asked = askedCall(request.conversation.tree.nodes, state.pausedHead, request.toolCallId)
  let answer: Answer
  if (request.decision !== undefined) {
    if (asked === undefined) {
      return fail('not-paused', `no assistant message asks for ${request.toolCallId}`)
    }
    answer = { kind: 'decision', decision: request.decision, call: asked.call }
  } else {
    const dangling = state.dangling.find((call) => call.toolCallId === request.toolCallId)
    if (dangling === undefined || request.result === undefined) {
      return fail('not-paused', `no readable intent record for ${request.toolCallId}`)
    }
    answer = { kind: 'result', result: request.result, name: dangling.name }
  }

  // Measured through the same function a sweep uses, so a call cannot be
  // within its deadline to one and past it to the other.
  const wait = measureSuspension(
    request.runId,
    events,
    config.tools,
    config.defaultSuspensionTimeoutMs,
    now,
  )
  if (wait === undefined) {
    return fail('not-paused', `no readable intent record for ${request.toolCallId}`)
  }
  const waitedMs = wait.waitedMs

  if (isExpired(wait)) {
    await expireSuspension({
      driver: request.driver,
      conversation: request.conversation,
      expired: wait,
      context: request.context,
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
    })
    return fail('expired', expiryMessage(wait))
  }

  // Validated. From here, resuming takes over from a stalled writer the way any resumed writer
  // does — a fresh epoch on the run stream, so a stalled process that wakes
  // up later fails its next write instead of racing this one.
  const run = await openRun(request.driver, request.conversation, request.context, {
    runId: request.runId,
    now,
    ...(request.sink === undefined ? {} : { sink: request.sink }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })

  // The turn's clock picks up where the earlier parts of the run left it.
  // Time spent paused does not count, so a person who answers late does not
  // find the turn already out of time.
  const turnLimit = limitTurn(request.signal, config.turnTimeoutMs, workingTimeMs(events))
  const live = withSignal(request, turnLimit.signal)
  try {
    // The first write of the resume, before the answer is recorded or an
    // approved call runs. When another process has taken the conversation over,
    // stopping here leaves the run paused, so the caller can open the
    // conversation again and resume it.
    const takenOver = await run.recordStatus('running')
    if (takenOver !== undefined) throw takenOver
    const refs: StageRefs = {
      ...(state.pausedStepId === undefined ? {} : { stepId: state.pausedStepId }),
      toolCallId: request.toolCallId,
    }
    const answered = await answerCall(run, live, {
      refs,
      registry,
      config,
      guardrails,
      now,
      stepIndex: state.lastStepIndex,
      pausedHead: state.pausedHead,
      waitedMs,
      answer,
    })
    if ('status' in answered) return answered
    const { head, seq } = answered

    // The calls the model asked for after the paused one, in the same step,
    // run now, the way they would have in a run that never paused. One of
    // them may pause the run again. The loop parses the reply with the
    // request's own schema, so the value has the type that schema gives it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above
    return (await finishStep(
      run,
      live,
      { config, policy, registry, guardrails, now },
      {
        events,
        stepId: state.pausedStepId,
        stepIndex: state.lastStepIndex,
        node: asked?.node,
        rest: asked?.rest ?? [],
        head,
        seq,
        refs,
        ...(answered.endTurn === undefined
          ? {}
          : { ending: { toolCallId: request.toolCallId, text: answered.endTurn } }),
      },
    )) as TurnResult<ReplyOf<Schema>>
  } finally {
    turnLimit.stop()
    await run.close()
  }
}

/**
 * What a run holds part-way through a step, for {@link finishStep}.
 *
 * @internal
 */
export interface StepRemainder {
  /** The run's own events, read off its stream. */
  readonly events: readonly DurableEvent[]
  readonly stepId: StepId | undefined
  readonly stepIndex: number
  /** The assistant node that asked for the step's calls, when it can be found. */
  readonly node: MessageNode | undefined
  /** The step's calls that still have to run, in the order the model asked. */
  readonly rest: readonly ToolCall[]
  readonly head: NodeId
  readonly seq: number
  /** The refs `step.completed` and the turn's ending carry. */
  readonly refs: StageRefs
  /** An answer to end the turn, offered by a call the caller already settled. */
  readonly ending?: TurnEnding
}

/**
 * The settings a run resolved before it took over its stream.
 *
 * @internal
 */
export interface StepSettings {
  readonly config: ReturnType<typeof resolveConfig>
  readonly policy: AssemblyPolicy
  readonly registry: ToolRegistry
  readonly guardrails: readonly Guardrail[]
  readonly now: () => number
}

/**
 * Finishes a step a run left part-way, then runs the steps after it.
 *
 * Runs the calls still owed, checks an answer offered to end the turn, writes
 * `step.completed`, and hands over to the step loop. A resumed pause and a run
 * that recovery carries on after a crash both end their step here, so the two
 * cannot drift apart.
 *
 * @internal
 */
export async function finishStep(
  run: RunWriter,
  request: TurnRequest,
  settings: StepSettings,
  remainder: StepRemainder,
): Promise<TurnResult> {
  const { config, policy, registry, guardrails, now } = settings
  const { events, stepId, stepIndex, node, refs } = remainder
  let { head, seq } = remainder
  const stepRefs: StageRefs = stepId === undefined ? {} : { stepId }
  const toolCalls = [...toolCallsFrom(events)]
  let restEnding: TurnEnding | undefined
  if (remainder.rest.length > 0) {
    const offered = offeredIn(events, stepId, config.tools)
    const held = skillHeldTools(
      config.skills,
      pathTo(request.conversation.tree, node?.parentNodeId),
      skillLoadLimit(config),
    )
    const rest = await runStepCalls(
      run,
      request,
      registry,
      remainder.rest,
      {
        refs: stepRefs,
        stepIndex,
        now,
        tools: config.tools,
        ...(offered === undefined ? {} : { offered }),
        ...(held.size === 0 ? {} : { held, skills: config.skills }),
        conversation: request.conversation,
        principal: request.context.principal,
        host: request.hostContext,
        ...(request.fulfiller === undefined ? {} : { fulfiller: request.fulfiller }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        ...(config.toolTimeoutMs === undefined ? {} : { toolTimeoutMs: config.toolTimeoutMs }),
        endingChecked: checksEndings(guardrails),
      },
      { head, seq, toolCalls, concurrency: config.toolConcurrency },
    )
    if (!('settled' in rest)) return rest
    head = rest.head
    seq = rest.seq
    restEnding = rest.ending
  }

  // A call earlier in the step offered first, so it wins, the same as it
  // would have in a run that never stopped.
  const ending = earlierEnding(events, stepId) ?? remainder.ending ?? restEnding
  const retries = guardrailRetriesFrom(events)
  const used = new Map(retries.used)
  const notes = new Map(retries.notes.map((note) => [note.guardrailId, note]))
  if (ending !== undefined) {
    const response = stepResponse(events, stepId, node)
    let checked: EndingOutcome
    try {
      checked = await checkEnding(
        run,
        guardrails,
        ending,
        response,
        // The step's refs alone. The ending may be an earlier call's, so the
        // event names its call in `fromToolCall`, not through these refs.
        stepRefs,
        {
          scope: request.conversation.scope,
          runId: run.runId,
          host: request.hostContext,
          // A log written before steps had ids names none. The check still
          // runs, because the ending must not go out unchecked.
          stepId: stepId ?? toStepId('step_unknown'),
          stepIndex,
          path: currentPath(request.conversation.tree),
        },
        { used, stepLeft: stepIndex + 1 < config.maxSteps },
        now,
      )
    } catch (error) {
      if (!(error instanceof GuardrailThrew)) throw error
      return await failRun(
        run,
        stepIndex,
        GUARDRAIL_FAILED,
        `the guardrail ${error.guardrailId} threw: ${errorMessage(error.cause)}`,
        head,
      )
    }
    if ('end' in checked) {
      return await endTurn(run, stepIndex, refs, head, checked.end, response)
    }
    // The checks dropped the ending, so the model answers on the next step.
    if (checked.retry !== undefined) {
      const { guardrailId, note } = checked.retry
      used.set(guardrailId, (used.get(guardrailId) ?? 0) + 1)
      notes.set(guardrailId, { guardrailId, text: guardrailNoteText(guardrailId, note) })
    }
  }

  run.stage(STEP_COMPLETED, { stepIndex }, refs)

  return await runSteps(run, request, config, policy, registry, now, {
    stepIndex: stepIndex + 1,
    prior: priorFrom(events),
    head,
    seq,
    toolCalls,
    guardrailRetries: used,
    guardrailNotes: [...notes.values()],
    replyRetries: replyRetriesFrom(events),
  })
}

/**
 * Runs the steps after `stepIndex`, from what the run's log says about the
 * steps before it: the statements already restated, the calls asked for, and
 * the guardrail and reply retries used.
 *
 * Recovery uses it to carry on a run whose step never got a model answer.
 *
 * @internal
 */
export async function runNextSteps(
  run: RunWriter,
  request: TurnRequest,
  settings: StepSettings,
  from: {
    readonly events: readonly DurableEvent[]
    readonly stepIndex: number
    readonly head: NodeId | undefined
    readonly seq: number
  },
): Promise<TurnResult> {
  const { config, policy, registry, now } = settings
  const retries = guardrailRetriesFrom(from.events)
  return await runSteps(run, request, config, policy, registry, now, {
    stepIndex: from.stepIndex,
    prior: priorFrom(from.events),
    head: from.head,
    seq: from.seq,
    toolCalls: toolCallsFrom(from.events),
    guardrailRetries: retries.used,
    guardrailNotes: retries.notes,
    replyRetries: replyRetriesFrom(from.events),
  })
}

/** What `answerCall` needs beyond the request. */
interface AnswerInput {
  readonly refs: StageRefs
  readonly registry: ToolRegistry
  readonly config: {
    readonly tools: readonly ToolDeclaration[]
    readonly toolTimeoutMs: number | undefined
  }
  readonly guardrails: readonly Guardrail[]
  readonly now: () => number
  readonly stepIndex: number
  readonly pausedHead: NodeId
  readonly waitedMs: number
  readonly answer: Answer
}

/**
 * The answer a resume brings: a client's result for the tool its intent
 * record names, or a person's decision on the call as the model asked for it.
 */
type Answer =
  | {
      readonly kind: 'result'
      readonly result: Omit<ToolResult, 'slots'>
      readonly name: string
    }
  | { readonly kind: 'decision'; readonly decision: ToolCallDecision; readonly call: ToolCall }

/** The answered call's `tool` node is on the conversation. */
interface Answered {
  readonly head: NodeId
  readonly seq: number
  /** The answer the result offered to end the turn with. */
  readonly endTurn: string | undefined
}

/**
 * Writes the answer down and appends the call's `tool` node: a client's
 * result as it came, or a person's decision, which runs the call on a yes.
 * A run that cannot go on comes back failed.
 */
async function answerCall(
  run: RunWriter,
  request: ResumeTurnRequest,
  input: AnswerInput,
): Promise<Answered | TurnFailed> {
  const { refs, guardrails, stepIndex, pausedHead } = input
  const toolCallId = request.toolCallId

  const { answer } = input
  if (answer.kind === 'decision') {
    const outcome = await settleDecision(run, input.registry, answer.call, answer.decision, {
      refs,
      stepIndex,
      now: input.now,
      tools: input.config.tools,
      head: pausedHead,
      conversation: request.conversation,
      principal: request.context.principal,
      host: request.hostContext,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(input.config.toolTimeoutMs === undefined
        ? {}
        : { toolTimeoutMs: input.config.toolTimeoutMs }),
      endingChecked: checksEndings(guardrails),
    })
    if (outcome === undefined) {
      return await failRun(
        run,
        stepIndex,
        'intent-not-durable',
        `the intent record for tool call ${toolCallId} could not be made durable, so it was not run`,
        pausedHead,
      )
    }
    const committed = await commitCall(run, request, refs, toolCallId, outcome, pausedHead)
    if (!committed.ok) {
      return await failRun(run, stepIndex, committed.code, committed.message, committed.head)
    }
    return { head: committed.head, seq: committed.seq, endTurn: outcome.endTurn }
  }

  const { result } = answer
  const isError = result.isError ?? false
  run.stage(
    TOOL_CALL_COMPLETED,
    {
      name: answer.name,
      result: inlineText(result.content, ['tool-io']),
      isError,
      durationMs: input.waitedMs,
      fulfilledBy: { kind: 'client' },
      ...(result.endTurn === undefined
        ? {}
        : { endTurn: inlineText(result.endTurn.text, endingTags(checksEndings(guardrails))) }),
    },
    refs,
  )

  const appended = await run.appendMessage(
    {
      role: 'tool',
      parts: [inlineText(result.content, ['tool-io'])],
      toolCallId,
      ...(isError ? { isError: true } : {}),
    },
    pausedHead,
  )
  if (!appended.ok) {
    // The user forked while the run was suspended, so the arriving result
    // now belongs to an abandoned branch. This gets the same stale-head
    // rejection as any other command that tries to touch the head. A
    // conversation deleted in the same window is the other way to get here,
    // and it says so rather than blaming a fork nobody made.
    return await failRun(
      run,
      stepIndex,
      appended.reason === 'deleted' ? CONVERSATION_DELETED : 'stale-head',
      appended.reason === 'deleted'
        ? 'the conversation was deleted while the run was suspended'
        : 'the head moved while the run was suspended',
    )
  }
  return { head: appended.head, seq: appended.seq, endTurn: result.endTurn?.text }
}
