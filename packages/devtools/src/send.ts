/**
 * Saying something to a conversation from the dev tools, and letting the model
 * answer.
 *
 * ## This writes, and writing is not what dev tools usually do
 *
 * Everything else here reads. The dev tools follow the rule that they never
 * open a writer on a conversation some other host has live, and
 * this is the one place that rule has to be stated rather than followed for
 * free — because opening a writer bumps the conversation's epoch, so the new
 * writer takes over and the old writer's next write is rejected. If you point `whorl-dev` at a database a
 * running application owns and send a message, that application's next write
 * fails. That is not a bug to fix here; it is what the epoch is for.
 *
 * So this is for the local loop, where `whorl-dev` is the only thing writing:
 * open a conversation, say something, watch the run answer. It needs a host to
 * be injected, exactly as `/replay` does, and answers 501 without one.
 *
 * ## One writer per conversation
 *
 * Opening a fresh writer per request would make the request before it lose its writer — the
 * second message sent would kill the run started by the first. So writers are
 * opened once per conversation and kept. Two messages sent at once are safe
 * without any locking of our own: a writer serializes its own commands, and
 * the second message names a head the first has already moved off, so it is
 * refused as stale rather than racing.
 */

import {
  openConversation,
  pathTo,
  type CalledSkill,
  type ConversationWriter,
} from '@rharvey/whorl/conversation'
import {
  nodeId,
  runId,
  traceId,
  ulid,
  type NodeId,
  type RefContent,
  type RunId,
  type ToolCallId,
} from '@rharvey/whorl/events'
import {
  StaleEpochError,
  StreamDestroyedError,
  type ConversationScope,
  type LogNotifier,
  type StorageDriver,
} from '@rharvey/whorl/log'
import {
  inlineText,
  recoverRuns,
  resumeTurn,
  runTurn,
  UnknownSkillError,
  type ToolCallDecision,
  type TurnResult,
} from '@rharvey/whorl/run'
import type { ToolResult } from '@rharvey/whorl/tools'
import type { ApplyResult, BranchReason, CommandContext } from '@rharvey/whorl/conversation'
import {
  agentOf,
  bindingName,
  otherAgent,
  recordedAgent,
  servedAgents,
  type OtherAgent,
  type ServedAgents,
} from './agents.js'
import { agentRunConfig, type AgentsHostOptions, type HostOptions } from './host.js'
import { checkingAnswers } from './unstable.js'
import { suspendedCall } from './runs.js'

/**
 * The writers this server has open, one per conversation, kept for the life of
 * the process. A dev session touches a handful of conversations, so nothing is
 * swept — `close` lets them all go at once.
 *
 * @advanced
 */
export class ConversationWriters {
  readonly #driver: StorageDriver
  readonly #secretHashKey: HostOptions['secretHashKey']
  readonly #notifier: LogNotifier | undefined
  readonly #open = new Map<string, Promise<ConversationWriter>>()
  readonly #turns = new Set<Promise<unknown>>()

  constructor(
    driver: StorageDriver,
    secretHashKey: HostOptions['secretHashKey'],
    notifier?: LogNotifier,
  ) {
    this.#driver = driver
    this.#secretHashKey = secretHashKey
    this.#notifier = notifier
  }

  /** Handed on to each run, so what the run writes wakes readers the same way. */
  get notifier(): LogNotifier | undefined {
    return this.#notifier
  }

  writer(
    scope: ConversationScope,
    principal: CommandContext['principal'],
  ): Promise<ConversationWriter> {
    const key = `${scope.tenantId} ${scope.conversationId}`
    const held = this.#open.get(key)
    if (held !== undefined) return held
    const opening = openConversation(this.#driver, scope, {
      secretHashKey: this.#secretHashKey,
      principal,
      // Told after every flush, so a screen watching this conversation sees
      // the message land rather than waiting for its next poll.
      ...(this.#notifier === undefined ? {} : { notifier: this.#notifier }),
    }).then((conversation) => this.#recover(conversation, principal))
    this.#open.set(key, opening)
    // A failed open must not stay cached, or one bad moment would make every
    // later message to this conversation fail the same way.
    void opening.catch(() => {
      if (this.#open.get(key) === opening) this.#open.delete(key)
    })
    return opening
  }

  /**
   * Runs `use` with this conversation's writer. Another process, such as the
   * app these dev tools sit beside or the `whorl` CLI archiving a
   * conversation, may have written to it since this writer was opened.
   *
   * - **A write is then rejected,** and the writer stays broken. So this drops
   *   it and runs `use` once more on a fresh writer. The rejected write wrote
   *   nothing, and the fresh writer reads the log again before it accepts
   *   anything.
   * - **A refusal may be wrong,** because it is decided from the writer's own
   *   copy of the conversation. So the writer catches up and `use` runs once
   *   more. That leaves the conversation with the other process, because opening
   *   a fresh writer here would end a turn it is still running.
   */
  async using<T>(
    scope: ConversationScope,
    principal: CommandContext['principal'],
    use: (conversation: ConversationWriter) => Promise<T>,
  ): Promise<T> {
    const opening = this.writer(scope, principal)
    const held = await opening
    try {
      const result = await use(held)
      if (!changedNothing(result) || !(await held.catchUp(this.#driver))) return result
      return await use(held)
    } catch (error) {
      if (!(error instanceof StaleEpochError)) throw error
      const key = `${scope.tenantId} ${scope.conversationId}`
      // Only this writer. Another request may have replaced it already, and a
      // turn may be running on the replacement.
      if (this.#open.get(key) === opening) this.#open.delete(key)
      await held.close().catch(() => undefined)
      return use(await this.writer(scope, principal))
    }
  }

  /**
   * Closes this conversation's writer and forgets it, for a conversation that
   * takes no more writes, such as one just deleted.
   */
  async release(scope: ConversationScope): Promise<void> {
    const key = `${scope.tenantId} ${scope.conversationId}`
    const held = this.#open.get(key)
    if (held === undefined) return
    this.#open.delete(key)
    await held.then((writer) => writer.close()).catch(() => undefined)
  }

  /**
   * Ends any run a process that died left open in this conversation, before
   * the writer is handed out.
   *
   * This server has just taken the conversation's writer, so no turn of its own
   * is running there yet. A run still open is one an earlier process started
   * and never finished. Ending it closes any request it left out, so the
   * metrics projection counts that spend, and gives each unfinished tool call a
   * failed result, so the next turn's model sees what happened. A failure here
   * fails the open and releases the writer, because a writer handed out over a
   * recovery that did not happen would hide that spend for the life of the
   * process.
   */
  async #recover(
    conversation: ConversationWriter,
    principal: CommandContext['principal'],
  ): Promise<ConversationWriter> {
    try {
      await recoverRuns({
        driver: this.#driver,
        conversation,
        context: { traceId: traceId(`trace_${ulid()}`), initiator: 'system', principal },
        ...(this.#notifier === undefined ? {} : { notifier: this.#notifier }),
      })
    } catch (error) {
      await conversation.close().catch(() => undefined)
      throw error
    }
    return conversation
  }

  /** A turn started and not yet finished, so shutdown can wait for it. */
  follow(turn: Promise<unknown>): void {
    this.#turns.add(turn)
    void turn.catch(() => undefined).finally(() => this.#turns.delete(turn))
  }

  async close(): Promise<void> {
    // Runs first. A turn still stepping is about to append, and closing the
    // writer under it would fail that append for no reason — on the way out,
    // of all times, when the events it is writing are the record of what
    // happened.
    await Promise.allSettled(this.#turns)
    const opening = [...this.#open.values()]
    this.#open.clear()
    const settled = await Promise.allSettled(opening)
    await Promise.all(
      settled
        .filter((result) => result.status === 'fulfilled')
        .map((result) => result.value.close().catch(() => undefined)),
    )
  }
}

/**
 * Whether a command answered from the writer's copy of the conversation and
 * wrote nothing: it was refused, or it found the conversation already as asked.
 */
function changedNothing(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false
  return ('ok' in result && result.ok === false) || ('changed' in result && !result.changed)
}

/**
 * A message to send from the dev tools, with the head it follows.
 *
 * @advanced
 */
export interface SendMessageInput {
  /** The message's words. Empty only when `files` or `skills` is not. */
  readonly text: string
  /** Files already stored in the conversation, after the text. */
  readonly files?: readonly RefContent[]
  /**
   * Skills to call with the message, by name. One a person may not call throws
   * an `UnknownSkillError`, and nothing is written.
   */
  readonly skills?: readonly string[]
  /**
   * The message this one follows. `undefined` claims the conversation is
   * empty. The wire says that with `null`, because JSON has no `undefined`.
   */
  readonly expectedHeadNodeId: NodeId | undefined
  /**
   * Present when the message answers an older node instead of the head — a
   * reply from earlier in the stream, which cuts a branch there rather than
   * appending under the live head. `expectedHeadNodeId` above still guards
   * the live head, exactly as an ordinary send does; `fromNodeId` is the
   * node the new branch grows from.
   */
  readonly fork?: { readonly fromNodeId: NodeId; readonly reason: BranchReason }
  /**
   * The agent to answer, for the first message of a conversation. Left out,
   * the default agent does. Every later message goes to the conversation's own
   * agent, and one that names another is refused.
   */
  readonly agent?: string
}

/**
 * Whether the message was written, and if not, why.
 *
 * @advanced
 */
export type SendMessageOutcome =
  | { readonly ok: true; readonly runId: string; readonly head: string; readonly seq: number }
  | { readonly ok: false; readonly reason: 'stale-head'; readonly actualHead?: string | undefined }
  | { readonly ok: false; readonly reason: 'deleted' }
  /**
   * The id belonged to a conversation that was deleted and erased. The id
   * cannot be used again, so a new conversation needs a new one.
   */
  | { readonly ok: false; readonly reason: 'destroyed'; readonly error: string }
  /** The conversation belongs to another agent, or to one that is not served. Nothing was written. */
  | {
      readonly ok: false
      readonly reason: 'other-agent'
      readonly agent: string | undefined
      readonly error: string
    }

type Refused = Extract<SendMessageOutcome, { ok: false }>

/** A message that was written, with what starting its run needs. */
interface Accepted {
  readonly conversation: ConversationWriter
  readonly agent: HostOptions
  readonly asked: Extract<ApplyResult, { ok: true }>
}

/**
 * Appends the message — or, with `fork`, cuts a branch at an older node and
 * appends there — and starts a run, then answers without waiting for it. The
 * message is on disk by the time this returns; what the run does next shows
 * up in the conversation's recorded events, which is where the UI reads it
 * from. A message to an archived conversation unarchives it.
 *
 * The first message binds the conversation to the agent that answers it, in
 * the same write. A message naming an agent that is not served throws a
 * `TypeError`.
 *
 * @advanced
 */
export async function sendMessage(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions | AgentsHostOptions,
  scope: ConversationScope,
  context: CommandContext,
  input: SendMessageInput,
): Promise<SendMessageOutcome> {
  const draft = {
    ...context,
    expectedHeadNodeId: input.expectedHeadNodeId,
    role: 'user' as const,
    parts: [
      ...(input.text === '' ? [] : [inlineText(input.text, ['user-content'])]),
      ...(input.files ?? []),
    ],
  }
  const served = servedAgents(host)
  let opened: Accepted
  try {
    const write = async (writer: ConversationWriter): Promise<Accepted | Refused> => {
      // Chosen before anything is written, so a refused message leaves no trace.
      const agent = await chooseAgent(driver, served, writer, input.agent)
      if ('ok' in agent) return agent
      const name = bindingName(agent)
      const skills = await callSkills(agent, writer, input)
      const asked =
        input.fork === undefined
          ? await writer.appendMessage({
              ...draft,
              ...skills,
              ...(name === undefined ? {} : { agent: name }),
            })
          : await writer.createBranch({
              ...draft,
              ...skills,
              fromNodeId: input.fork.fromNodeId,
              reason: input.fork.reason,
            })
      if (!asked.ok) {
        // Two first messages at once: the other one bound the conversation.
        if (asked.reason === 'other-agent') return otherAgent(served, asked.agent)
        return asked.reason === 'stale-head'
          ? { ok: false, reason: 'stale-head', actualHead: asked.actualHead }
          : { ok: false, reason: 'deleted' }
      }
      return { conversation: writer, agent, asked }
    }
    const outcome = await writers.using(scope, context.principal, write)
    if ('ok' in outcome) return outcome
    opened = outcome
  } catch (error) {
    // The driver keeps a tombstone where a destroyed conversation was, and
    // refuses to open it again. Said plainly, because the screen shows it.
    if (!(error instanceof StreamDestroyedError)) throw error
    return {
      ok: false,
      reason: 'destroyed',
      error: `conversation ${scope.conversationId} was deleted and erased, so its id cannot be used again. Start a new conversation under another id.`,
    }
  }
  const { conversation, agent, asked } = opened

  // A message sent to an archived conversation brings it back to the list,
  // the way a mail app treats a reply in an archived thread. The archive is the
  // dev tools' listing choice, so the dev tools undo it here.
  if (conversation.archived) await conversation.unarchive(context)

  const startedRunId = runId(`run_${ulid()}`)
  const turn = runTurn({
    driver,
    conversation,
    // `system` because the run is not the person typing — it is what the
    // message caused. `causedBy` is the message itself, which is what ties
    // the run to the row above it in the stream.
    context: { ...context, initiator: 'system', causedBy: asked.eventId },
    ...checkingAnswers(agentRunConfig(agent)),
    // The run's own events are most of what a live screen is waiting for, so
    // it gets the same notifier the conversation writer has.
    ...(writers.notifier === undefined ? {} : { notifier: writers.notifier }),
    runId: startedRunId,
  })
  // Deliberately not awaited: the answer goes out as soon as the message is
  // durable. Nowhere left to report a failure to — it is recorded in the run's
  // own events, which is where the screen watching this conversation sees it.
  // Handed to `writers` so shutdown knows to wait for it.
  writers.follow(turn)
  void turn.catch((error: unknown) => {
    console.error('devtools runTurn failed', error)
  })

  return { ok: true, runId: startedRunId, head: asked.head, seq: asked.seq }
}

/**
 * The skills the message calls, read for the place it goes. A message the
 * writer will refuse as stale has no need of them.
 */
async function callSkills(
  agent: HostOptions,
  writer: ConversationWriter,
  input: SendMessageInput,
): Promise<{ readonly skills?: readonly CalledSkill[] }> {
  const [first] = input.skills ?? []
  if (first === undefined || writer.deleted || writer.head !== input.expectedHeadNodeId) return {}
  if (agent.callableSkills === undefined) throw new UnknownSkillError(first)
  const parent = input.fork?.fromNodeId ?? writer.head
  return {
    skills: await agent.callableSkills.call(input.skills ?? [], pathTo(writer.tree, parent)),
  }
}

/**
 * The agent that answers a message, or the refusal.
 *
 * A bound conversation has its own agent. One with messages and no binding
 * belongs to the agent its latest run names, or to the default. Only a
 * conversation nothing was said in yet takes the agent the message names.
 */
async function chooseAgent(
  driver: StorageDriver,
  served: ServedAgents,
  conversation: ConversationWriter,
  requested: string | undefined,
): Promise<HostOptions | OtherAgent> {
  if (requested !== undefined && !served.byName.has(requested)) {
    throw new TypeError(`no agent "${requested}" in the config`)
  }
  const fresh = conversation.agent === undefined && conversation.tree.nodes.size === 0
  const name = fresh
    ? (requested ?? served.defaultAgent)
    : agentOf(served, await recordedAgent(driver, conversation.scope))
  const agent = served.byName.get(name)
  if (agent === undefined || (requested !== undefined && requested !== name)) {
    return otherAgent(served, name)
  }
  return agent
}

/**
 * Answers a suspended run, with a client's result for a client-side tool call
 * or a person's decision on a call that waits for approval, and continues it
 * if there is more to do.
 *
 * Awaited fully and returned as-is, unlike `sendMessage` above: `resumeTurn`
 * validates the submission against the log before it writes anything — a
 * stale `toolCallId`, a call that already expired, a run that is not
 * suspended at all — and none of that produces an event to read back later.
 * Firing this and forgetting it, the way a normal send does, would drop those
 * refusals on the floor; the caller has to see them.
 *
 * When another process took the conversation over while the run was suspended,
 * the answer goes in once more on a fresh writer. That is only right while the
 * run still waits for it. A run that lost the conversation after using the
 * answer stays failed, and its conversation stays with the other process.
 *
 * @internal
 */
export async function resumeSuspendedCall(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions,
  scope: ConversationScope,
  context: CommandContext,
  target: RunId,
  toolCallId: ToolCallId,
  answer: { readonly result: ToolResult } | { readonly decision: ToolCallDecision },
): Promise<TurnResult> {
  const resume = async (
    conversation: ConversationWriter,
  ): Promise<{ readonly result: TurnResult } | { readonly lost: StaleEpochError }> => {
    try {
      const result = await resumeTurn({
        driver,
        conversation,
        context,
        ...checkingAnswers(agentRunConfig(host)),
        ...(writers.notifier === undefined ? {} : { notifier: writers.notifier }),
        runId: target,
        toolCallId,
        ...answer,
      })
      return { result }
    } catch (error) {
      if (!(error instanceof StaleEpochError)) throw error
      const waiting = await suspendedCall(driver, scope, target)
      if (waiting?.toolCallId === toolCallId) throw error
      return { lost: error }
    }
  }
  const turn = writers.using(scope, context.principal, resume)
  writers.follow(turn)
  const outcome = await turn
  if ('lost' in outcome) throw outcome.lost
  return outcome.result
}

/**
 * `undefined` is a claim ("this conversation is empty"), not an omission. JSON
 * has no `undefined`, so the wire encoding is: `null` makes the claim, and an
 * absent key is a real omission and a request error.
 */
export function readExpectedHead(value: unknown, present: boolean): NodeId | undefined {
  if (!present)
    throw new TypeError('"expectedHeadNodeId" is required — null claims an empty conversation')
  if (value === null) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError('"expectedHeadNodeId" must be a string or null')
  }
  return nodeId(value)
}

// Widened to `ReadonlySet<string>` so checking membership never has to narrow
// `value` down to `BranchReason` with a cast — the set is the wide side here.
const BRANCH_REASONS: ReadonlySet<string> = new Set(['edit', 'regenerate', 'retry', 'fork'])

function isBranchReason(value: unknown): value is BranchReason {
  return typeof value === 'string' && BRANCH_REASONS.has(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `undefined` when the request named no fork — an ordinary send under the head. */
export function readFork(value: unknown): SendMessageInput['fork'] {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) throw new TypeError('"fork" must be an object')
  const fromNodeId = value['fromNodeId']
  const reason = value['reason']
  if (typeof fromNodeId !== 'string' || fromNodeId.length === 0) {
    throw new TypeError('"fork.fromNodeId" must be a non-empty string')
  }
  if (!isBranchReason(reason)) {
    throw new TypeError('"fork.reason" must be one of edit, regenerate, retry, fork')
  }
  return { fromNodeId: nodeId(fromNodeId), reason }
}
