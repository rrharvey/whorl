/**
 * Recovering the runs a crash left open.
 *
 * A process can die anywhere in a run: while a model request is out, while a
 * tool runs, or between two steps. Each leaves a run stream with no ending, so
 * the run reads as running for good. A host calls {@link recoverRuns} for a
 * conversation when it starts, before it runs a turn there. Every run that
 * never ended and is not paused gets a `run.recovered`, and then one of two
 * fates.
 *
 * - **Ended**, the default. A request still open gets
 *   `model.request.abandoned`, so metrics counts spend nobody measured. A tool
 *   call that started and never finished gets `tool.call.failed` and a failed
 *   `tool` node, so the next turn's model sees what happened. Then the run
 *   fails with `process-ended`, or with `request-abandoned` when a request was
 *   open. Nothing runs again, and no new spend starts with nobody watching.
 * - **Carried on**, when the host passes `carryOn`. Calls that are safe to run
 *   again run again under the key they had. A call whose effect may already
 *   have happened goes to the host's handler. Then the run goes on the way a
 *   resumed pause does.
 *
 * **What says the process is gone is the host, never a timeout.** A host that
 * has just started knows no turn of its own is running yet. Recovery takes over
 * each run's stream, so a process that was only stalled has its next write
 * rejected. The second writer wins.
 */

import {
  MESSAGE_APPENDED,
  type CommandContext,
  type ConversationWriter,
  type MessageNode,
  type ToolCall,
} from '../conversation/index.js'
import type { DurableEvent, NodeId, RunId, StepId, ToolCallId } from '../events/index.js'
import type { LogNotifier, StorageDriver, StreamId } from '../log/index.js'
import { NO_TOOLS } from '../tools/execute.js'
import type { ToolResult } from '../tools/index.js'
import { openRequest, REQUEST_ABANDONED, type AbandonedRequest } from './abandon.js'
import { inlineText } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  MODEL_REQUEST_ABANDONED,
  RUN_FAILED,
  RUN_RECOVERED,
  RUN_STATUS_CHANGED,
  STEP_FAILED,
  STEP_COMPLETED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_STARTED,
  type RecoveredCall,
} from './events.js'
import { resolveGuardrails } from './guardrail.js'
import {
  checkReplySettings,
  commitCall,
  failRun,
  servesConversation,
  withSignal,
  type CallOutcome,
  type TurnRequest,
  type TurnResult,
} from './loop.js'
import { resolveConfig } from './policy.js'
import { readStream } from './read.js'
import { finishStep, runNextSteps, type StepSettings } from './resume-turn.js'
import { reconcile, type DanglingCall, type RunState } from './resume.js'
import { checkSkillTools } from './skills.js'
import { limitTurn, workingTimeMs } from './time-limit.js'
import { openRun, type RunWriter, type StageRefs } from './writer.js'

/**
 * The code a run carries when recovery ends it after its process ended, and
 * the code each of its unfinished calls fails with.
 *
 * @stable
 */
export const PROCESS_ENDED = 'process-ended'

/**
 * What a host's handler decides for a call whose effect may already have
 * happened.
 *
 * - `result`: the host found out what happened, and this is the call's result.
 * - `retry`: run the call again, under the key it had before.
 * - `fail`: give the call a failed result that says the outcome is not known.
 *
 * @stable
 */
export type UnknownOutcomeAnswer =
  | { readonly kind: 'result'; readonly result: Pick<ToolResult, 'content' | 'isError'> }
  | { readonly kind: 'retry' }
  | { readonly kind: 'fail' }

/**
 * Asked once for each `unknown-outcome` call of a run recovery carries on.
 *
 * @stable
 */
export type UnknownOutcomeHandler = (
  call: DanglingCall,
  runId: RunId,
) => UnknownOutcomeAnswer | Promise<UnknownOutcomeAnswer>

/**
 * What recovery needs to carry a run on: everything a turn takes except what
 * {@link RecoverRunsRequest} already names, plus a handler for calls whose
 * outcome is unknown.
 *
 * @stable
 */
export interface CarryOn extends Omit<
  TurnRequest,
  'driver' | 'conversation' | 'context' | 'notifier' | 'runId' | 'parentRunId' | 'eval'
> {
  /** Absent means each `unknown-outcome` call fails, as it would if the run ended. */
  readonly unknownOutcome?: UnknownOutcomeHandler
}

/**
 * Settings for `recoverRuns`.
 *
 * @stable
 */
export interface RecoverRunsRequest {
  readonly driver: StorageDriver
  /** The conversation's writer, which the starting host has just opened. */
  readonly conversation: ConversationWriter
  /** Who is recovering. Each run's events name the event they follow as their cause. */
  readonly context: CommandContext
  readonly notifier?: LogNotifier
  /**
   * Carry on the conversation's active run instead of ending it. Every other
   * run, and every sub-run, is ended either way.
   */
  readonly carryOn?: CarryOn
}

/**
 * One run recovery found left open, and what it did.
 *
 * @stable
 */
export interface RecoveredRun {
  readonly runId: RunId
  /** Set when the run is a sub-run, such as a compaction or a tool's own model call. */
  readonly parentRunId?: RunId
  readonly action: 'ended' | 'carried-on'
  /** The request recovery closed, when one was still open. */
  readonly abandoned?: AbandonedRequest
  /** Each call that had started and never finished, and what recovery did with it. */
  readonly calls: readonly RecoveredCall[]
  /** How the run ended after recovery carried it on. */
  readonly result?: TurnResult
}

/** A run recovery found with no ending, as read off its stream. */
interface OpenRun {
  readonly stream: StreamId & { readonly runId: RunId }
  readonly events: readonly DurableEvent[]
  readonly state: RunState
  readonly parentRunId: RunId | undefined
  readonly abandoned: AbandonedRequest | undefined
}

/** The last step a run's log shows starting, and whether the log also ends it. */
interface LastStep {
  readonly stepIndex: number
  readonly stepId: StepId | undefined
  readonly open: boolean
}

/** What the conversation still owes the run's last step, read from the head. */
type Owed =
  /** The head ends on the model's question: no model answer for the step yet. */
  | { readonly kind: 'answer' }
  /**
   * The head ends on an assistant node that asked for calls. `calls` are the
   * ones with no `tool` node yet, and may be empty.
   */
  | {
      readonly kind: 'calls'
      readonly node: MessageNode
      readonly calls: readonly ToolCall[]
      /** The conversation's head, where the next `tool` node goes. */
      readonly head: NodeId
    }
  /** The head ends on an answer with no calls: nothing is left to run. */
  | { readonly kind: 'nothing' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function lastStep(events: readonly DurableEvent[]): LastStep {
  let last: LastStep = { stepIndex: -1, stepId: undefined, open: false }
  for (const event of events) {
    if (event.type === STEP_STARTED) {
      const index = isRecord(event.payload) ? event.payload['stepIndex'] : undefined
      if (typeof index !== 'number') continue
      last = { stepIndex: index, stepId: event.stepId, open: true }
    } else if (
      (event.type === STEP_COMPLETED || event.type === STEP_FAILED) &&
      event.stepId === last.stepId
    ) {
      last = { ...last, open: false }
    }
  }
  return last
}

/** What recovery reads off the conversation's own stream. */
interface ConversationFacts {
  /** The run the last `run.status.changed` names as running, if any. */
  readonly active: RunId | undefined
  /** When each message joined the tree, by the clock of the process that appended it. */
  readonly appendedAt: ReadonlyMap<NodeId, number>
}

async function conversationFacts(
  driver: StorageDriver,
  conversation: ConversationWriter,
): Promise<ConversationFacts> {
  let active: RunId | undefined
  const appendedAt = new Map<NodeId, number>()
  for (const event of await readStream(driver, conversation.stream)) {
    if (!isRecord(event.payload)) continue
    if (event.type === MESSAGE_APPENDED) {
      const { nodeId } = event.payload
      // Our own writer produced this payload, and a node id is a branded string.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      if (typeof nodeId === 'string') appendedAt.set(nodeId as NodeId, event.ts)
      continue
    }
    if (event.type !== RUN_STATUS_CHANGED) continue
    const { runId, status } = event.payload
    // Our own writer produced this payload, and a run id is a branded string.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    active = status === 'running' && typeof runId === 'string' ? (runId as RunId) : undefined
  }
  return { active, appendedAt }
}

/**
 * What the head says the run's last step still owes: walks up past the `tool`
 * nodes at the end of the branch to the node before them.
 */
function owedAt(conversation: ConversationWriter): Owed {
  const nodes = conversation.tree.nodes
  const answered = new Set<ToolCallId>()
  let node = conversation.head === undefined ? undefined : nodes.get(conversation.head)
  while (node?.role === 'tool') {
    if (node.toolCallId !== undefined) answered.add(node.toolCallId)
    node = node.parentNodeId === undefined ? undefined : nodes.get(node.parentNodeId)
  }
  if (node?.role !== 'assistant') return { kind: 'answer' }
  const asked = node.toolCalls ?? []
  if (asked.length === 0) return { kind: 'nothing' }
  return {
    kind: 'calls',
    node,
    calls: asked.filter((call) => !answered.has(call.toolCallId)),
    // A node was found from the head, so there is one.
    head: conversation.head ?? node.nodeId,
  }
}

/** The `tool.call.started` a dangling call was recorded with, for its step and its time. */
function startedEvent(
  events: readonly DurableEvent[],
  toolCallId: ToolCallId,
): DurableEvent | undefined {
  return events.findLast(
    (event) => event.type === TOOL_CALL_STARTED && event.toolCallId === toolCallId,
  )
}

/** The words a failed call's `tool` node and its event carry. */
function endedMessage(call: DanglingCall): string {
  return call.reconciliation === 'unknown-outcome'
    ? `the process running ${call.name} ended before its result was recorded, so whether it` +
        ` took effect is not known. Check before trying it again.`
    : `the process running ${call.name} ended before its result was recorded, and it was not` +
        ` run again.`
}

/** Stages `tool.call.failed` for one dangling call. Returns the outcome its `tool` node holds. */
function stageEndedCall(
  run: RunWriter,
  events: readonly DurableEvent[],
  call: DanglingCall,
  now: number,
): CallOutcome {
  const started = startedEvent(events, call.toolCallId)
  const message = endedMessage(call)
  run.stage(
    TOOL_CALL_FAILED,
    {
      name: call.name,
      code: PROCESS_ENDED,
      message,
      durationMs: started === undefined ? 0 : Math.max(0, now - started.ts),
    },
    {
      ...(started?.stepId === undefined ? {} : { stepId: started.stepId }),
      toolCallId: call.toolCallId,
    },
  )
  return { content: message, isError: true }
}

/** Stages `model.request.abandoned` for a request still open. */
function stageAbandoned(run: RunWriter, abandoned: AbandonedRequest): void {
  run.stage(
    MODEL_REQUEST_ABANDONED,
    {
      code: REQUEST_ABANDONED,
      message:
        `the process that sent the ${abandoned.model} request ended before any response was` +
        ` recorded, so whether the provider answered or billed it is not known`,
    },
    abandoned.stepId === undefined ? {} : { stepId: abandoned.stepId },
  )
}

/** Opens a run's stream to recover it, naming the run's last event as the cause. */
async function openToRecover(
  request: RecoverRunsRequest,
  open: OpenRun,
  extra: { readonly now?: () => number; readonly sink?: NonNullable<TurnRequest['sink']> } = {},
): Promise<RunWriter> {
  const last = open.events.at(-1)
  return await openRun(
    request.driver,
    request.conversation,
    { ...request.context, ...(last === undefined ? {} : { causedBy: last.id }) },
    {
      runId: open.stream.runId,
      ...(open.parentRunId === undefined ? {} : { parentRunId: open.parentRunId }),
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
      ...extra,
    },
  )
}

/**
 * Ends one run a crash left open. Writes `run.recovered`, closes an open
 * request, fails each dangling call, and ends the step and the run.
 *
 * `appendNodes` is set only for the conversation's active run, whose calls
 * the branch at the head asked for. A failed `tool` node goes under the head
 * for each dangling call that has none, so the next turn's model reads why.
 */
async function endRun(
  request: RecoverRunsRequest,
  open: OpenRun,
  appendNodes: boolean,
): Promise<RecoveredRun> {
  const calls: RecoveredCall[] = open.state.dangling.map((call) => ({
    toolCallId: call.toolCallId,
    name: call.name,
    reconciliation: call.reconciliation,
    action: 'failed',
  }))
  const step = lastStep(open.events)
  const run = await openToRecover(request, open)
  try {
    run.stage(RUN_RECOVERED, { action: 'ended', stepIndex: step.stepIndex, calls })
    if (open.abandoned !== undefined) stageAbandoned(run, open.abandoned)

    const now = Date.now()
    const outcomes = new Map<ToolCallId, CallOutcome>()
    for (const call of open.state.dangling) {
      outcomes.set(call.toolCallId, stageEndedCall(run, open.events, call, now))
    }
    if (appendNodes && outcomes.size > 0) {
      const owed = owedAt(request.conversation)
      let head = request.conversation.head
      for (const call of owed.kind === 'calls' ? owed.calls : []) {
        const outcome = outcomes.get(call.toolCallId)
        if (outcome === undefined) continue
        // In turn, because each node goes under the one before it.
        // oxlint-disable-next-line eslint/no-await-in-loop
        const appended = await run.appendMessage(
          {
            role: 'tool',
            parts: [inlineText(outcome.content, ['tool-io'])],
            toolCallId: call.toolCallId,
            isError: true,
          },
          head,
        )
        // The head moved, so the branch these calls belong to is not current
        // any more. The run still ends, and the renderer fills the gap.
        if (!appended.ok) break
        head = appended.head
      }
    }

    const failure =
      open.abandoned === undefined
        ? {
            code: PROCESS_ENDED,
            message: 'the process running this turn ended before the turn finished',
          }
        : {
            code: REQUEST_ABANDONED,
            message:
              `the process that sent the ${open.abandoned.model} request ended before any` +
              ` response was recorded, so whether the provider answered or billed it is not known`,
          }
    if (step.open) {
      run.stage(
        STEP_FAILED,
        { ...failure, stepIndex: step.stepIndex },
        step.stepId === undefined ? {} : { stepId: step.stepId },
      )
    }
    const ended = run.stage(RUN_FAILED, failure)
    await run.flushThrough(ended.seq)
    await run.recordStatus('finished')
  } finally {
    await run.close()
  }
  return {
    runId: open.stream.runId,
    ...(open.parentRunId === undefined ? {} : { parentRunId: open.parentRunId }),
    action: 'ended',
    ...(open.abandoned === undefined ? {} : { abandoned: open.abandoned }),
    calls,
  }
}

/** What carrying on does with one dangling call of the step it finishes. */
type CarriedCall =
  | { readonly kind: 'rerun' }
  | { readonly kind: 'fail' }
  | { readonly kind: 'result'; readonly result: Pick<ToolResult, 'content' | 'isError'> }

/**
 * Carries on the conversation's active run. Settles the step the crash cut
 * short, then hands over to the step loop the way `resumeTurn` does.
 *
 * Falls back to ending the run when there is nothing left to carry on: the
 * head already holds an answer with no calls, or the run belongs to another
 * agent.
 */
async function carryOnRun(
  request: RecoverRunsRequest,
  carryOn: CarryOn,
  open: OpenRun,
  appendedAt: ReadonlyMap<NodeId, number>,
): Promise<RecoveredRun> {
  const owed = owedAt(request.conversation)
  if (owed.kind === 'nothing' || !servesConversation(carryOn.agent, request.conversation)) {
    return await endRun(request, open, true)
  }

  const turn: TurnRequest = {
    ...carryOn,
    driver: request.driver,
    conversation: request.conversation,
    context: request.context,
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  }
  const registry = turn.tools ?? NO_TOOLS
  const config = resolveConfig({
    ...turn.assembly,
    tools: turn.assembly.tools ?? registry.declarations,
  })
  const guardrails = resolveGuardrails(turn)
  checkReplySettings(turn)
  checkSkillTools(
    config.skills,
    config.tools.map((tool) => tool.name),
  )
  const now = turn.now ?? Date.now
  const settings: StepSettings = {
    config,
    policy: turn.policy ?? DEFAULT_POLICY,
    registry,
    guardrails,
    now,
  }

  // Decided before the stream is opened, so a handler that throws leaves the
  // run as it was for the next recovery to find.
  const decided = new Map<ToolCallId, CarriedCall>()
  for (const call of open.state.dangling) {
    if (call.reconciliation !== 'unknown-outcome') {
      decided.set(call.toolCallId, { kind: 'rerun' })
      continue
    }
    // One at a time, in the order the calls started, so a host's handler sees
    // them in the order they happened.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const answer = (await carryOn.unknownOutcome?.(call, open.stream.runId)) ?? { kind: 'fail' }
    decided.set(
      call.toolCallId,
      answer.kind === 'retry'
        ? { kind: 'rerun' }
        : answer.kind === 'fail'
          ? { kind: 'fail' }
          : { kind: 'result', result: answer.result },
    )
  }
  const calls: RecoveredCall[] = open.state.dangling.map((call) => {
    const kind = decided.get(call.toolCallId)?.kind
    return {
      toolCallId: call.toolCallId,
      name: call.name,
      reconciliation: call.reconciliation,
      action: kind === 'rerun' ? 'rerun' : kind === 'result' ? 'answered' : 'failed',
    }
  })

  const step = lastStep(open.events)
  const run = await openToRecover(request, open, {
    now,
    ...(turn.sink === undefined ? {} : { sink: turn.sink }),
  })
  // The turn's clock picks up with the working time the dead process used.
  // The time it lay dead does not count, so a host that restarts late does not
  // find the turn already out of time.
  const turnLimit = limitTurn(turn.signal, config.turnTimeoutMs, workingTimeMs(open.events))
  const live = withSignal(turn, turnLimit.signal)
  let result: TurnResult
  try {
    await run.recordStatus('running')
    run.stage(RUN_RECOVERED, { action: 'carried-on', stepIndex: step.stepIndex, calls })
    const stepRefs: StageRefs = step.stepId === undefined ? {} : { stepId: step.stepId }
    if (open.abandoned !== undefined) stageAbandoned(run, open.abandoned)
    // The assistant node at the head answered the open request when it joined
    // the tree after the request went out. Its message is on disk even though
    // the response event that came before it was lost with the buffer.
    const answered = (node: MessageNode): boolean =>
      open.abandoned === undefined ||
      (appendedAt.get(node.nodeId) ?? 0) >= open.abandoned.requestedAt
    if (owed.kind === 'calls' && answered(owed.node)) {
      result = await finishCalls(run, live, settings, open, step, owed, decided)
    } else {
      // The step never got its answer, so it ends here and a new one asks again.
      if (step.open) {
        run.stage(
          STEP_FAILED,
          {
            code: open.abandoned === undefined ? PROCESS_ENDED : REQUEST_ABANDONED,
            message: 'the process running this step ended before the model answered',
            stepIndex: step.stepIndex,
          },
          stepRefs,
        )
      }
      result = await runNextSteps(run, live, settings, {
        events: open.events,
        stepIndex: step.stepIndex + 1,
        head: request.conversation.head,
        seq: 0,
      })
    }
  } finally {
    turnLimit.stop()
    await run.close()
  }
  return {
    runId: open.stream.runId,
    action: 'carried-on',
    ...(open.abandoned === undefined ? {} : { abandoned: open.abandoned }),
    calls,
    result,
  }
}

/**
 * Settles the calls the head's assistant node still owes, then finishes the
 * step. A call the host answered, or one that fails, gets its `tool` node
 * here. Every other owed call runs through the loop's own call path, which
 * gives a rerun the same idempotency key, because the key is built from the
 * run, the step and the call.
 */
async function finishCalls(
  run: RunWriter,
  turn: TurnRequest,
  settings: StepSettings,
  open: OpenRun,
  step: LastStep,
  owed: Extract<Owed, { readonly kind: 'calls' }>,
  decided: ReadonlyMap<ToolCallId, CarriedCall>,
): Promise<TurnResult> {
  const stepIndex = Math.max(step.stepIndex, 0)
  const stepRefs: StageRefs = step.stepId === undefined ? {} : { stepId: step.stepId }
  const dangling = new Map(open.state.dangling.map((call) => [call.toolCallId, call]))
  let { head } = owed
  let seq = 0
  const rest: ToolCall[] = []
  for (const call of owed.calls) {
    const recorded = recordedOutcome(open.events, call.toolCallId)
    const danglingCall = dangling.get(call.toolCallId)
    const choice = decided.get(call.toolCallId)
    let outcome: CallOutcome | undefined = recorded
    if (outcome === undefined && danglingCall !== undefined && choice?.kind === 'fail') {
      outcome = stageEndedCall(run, open.events, danglingCall, settings.now())
    } else if (outcome === undefined && choice?.kind === 'result') {
      const isError = choice.result.isError ?? false
      run.stage(
        TOOL_CALL_COMPLETED,
        {
          name: call.name,
          result: inlineText(choice.result.content, ['tool-io']),
          isError,
          durationMs: 0,
          fulfilledBy: { kind: 'system' },
        },
        { ...stepRefs, toolCallId: call.toolCallId },
      )
      outcome = { content: choice.result.content, isError }
    }
    if (outcome === undefined) {
      rest.push(call)
      continue
    }
    // In turn, because each node goes under the one before it.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const committed = await commitCall(run, turn, stepRefs, call.toolCallId, outcome, head)
    if (!committed.ok) {
      // Ends the loop, so nothing waits behind it.
      // oxlint-disable-next-line eslint/no-await-in-loop
      return await failRun(run, stepIndex, committed.code, committed.message, committed.head)
    }
    head = committed.head
    seq = committed.seq
  }
  return await finishStep(run, turn, settings, {
    events: open.events,
    stepId: step.stepId,
    stepIndex,
    node: owed.node,
    rest,
    head,
    seq,
    refs: stepRefs,
  })
}

/**
 * The outcome the log already holds for a call whose `tool` node never landed.
 * A call that finished must not run again just because its node was lost.
 */
function recordedOutcome(
  events: readonly DurableEvent[],
  toolCallId: ToolCallId,
): CallOutcome | undefined {
  const event = events.findLast(
    (candidate) =>
      candidate.toolCallId === toolCallId &&
      (candidate.type === TOOL_CALL_COMPLETED || candidate.type === TOOL_CALL_FAILED),
  )
  if (event === undefined || !isRecord(event.payload)) return undefined
  if (event.type === TOOL_CALL_FAILED) {
    const message = event.payload['message']
    return { content: typeof message === 'string' ? message : 'the tool failed', isError: true }
  }
  const result = event.payload['result']
  const content =
    isRecord(result) && result['kind'] === 'inline' && typeof result['data'] === 'string'
      ? result['data']
      : ''
  return { content, isError: event.payload['isError'] === true }
}

/**
 * Finds every run under the conversation that a crash left open, and ends it
 * or carries it on. Returns what it did, one entry per run.
 *
 * Call it when a host starts, after opening the conversation's writer and
 * before running a turn there. A paused run is left alone, because its process
 * finished with it on purpose and a sweep for expired pauses covers it.
 * Calling it again changes nothing, because every run it touched has ended or
 * is running in this call. Calling it while another process is still running a
 * turn in the same conversation ends that turn, so a host that shares a
 * conversation across processes must not.
 *
 * Reads every run stream under the conversation once, and the conversation's
 * own stream once, so it belongs at start-up and not in a loop.
 *
 * @stable
 */
export async function recoverRuns(request: RecoverRunsRequest): Promise<readonly RecoveredRun[]> {
  if (request.conversation.deleted) return []
  const streams = await request.driver.listStreams(request.conversation.scope)
  const found: OpenRun[] = []
  for (const stream of streams) {
    if (stream.scope !== 'run') continue
    // One stream at a time, so a start-up sweep does not turn into a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(request.driver, stream)
    if (events.length === 0) continue
    const state = reconcile(stream.runId, events)
    if (state.finished || state.pausedToolCallId !== undefined) continue
    found.push({
      stream,
      events,
      state,
      parentRunId: events.find((event) => event.parentRunId !== undefined)?.parentRunId,
      abandoned: openRequest(stream.runId, events),
    })
  }
  if (found.length === 0) return []

  const { active, appendedAt } = await conversationFacts(request.driver, request.conversation)
  const recovered: RecoveredRun[] = []
  let carried: OpenRun | undefined
  for (const open of found) {
    const isActive = open.parentRunId === undefined && open.stream.runId === active
    if (isActive && request.carryOn !== undefined) {
      carried = open
      continue
    }
    // In turn, each through the one conversation writer the caller holds.
    // oxlint-disable-next-line eslint/no-await-in-loop
    recovered.push(await endRun(request, open, isActive))
  }
  // Last, after every sub-run has ended, because carrying on may take a while.
  if (carried !== undefined && request.carryOn !== undefined) {
    recovered.push(await carryOnRun(request, request.carryOn, carried, appendedAt))
  }
  return recovered
}
