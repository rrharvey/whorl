/**
 * Saying something to a conversation from the dev tools, and letting the model
 * answer.
 *
 * ## This writes, and writing is not what dev tools usually do
 *
 * Everything else here reads. `docs/devtools.md` sets the rule that the dev
 * tools never open a writer on a conversation some other host has live, and
 * this is the one place that rule has to be stated rather than followed for
 * free — because opening a writer bumps the conversation's epoch, which fences
 * whatever writer was open before. If you point `whorl-serve` at a database a
 * running application owns and send a message, that application's next write
 * fails. That is not a bug to fix here; it is what fencing is for.
 *
 * So this is for the local loop, where `whorl-serve` is the only thing writing:
 * open a conversation, say something, watch the run answer. It needs a host to
 * be injected, exactly as `/replay` does, and answers 501 without one.
 *
 * ## One writer per conversation
 *
 * Opening a fresh writer per request would fence the request before it — the
 * second message sent would kill the run started by the first. So writers are
 * opened once per conversation and kept. Two messages sent at once are safe
 * without any locking of our own: a writer serializes its own commands, and
 * the second message names a head the first has already moved off, so it is
 * refused as stale rather than racing.
 */

import { openConversation, type ConversationWriter } from '@rrharvey/whorl-conversation'
import {
  nodeId,
  runId,
  traceId,
  ulid,
  type NodeId,
  type RunId,
  type ToolCallId,
} from '@rrharvey/whorl-events'
import type { ConversationScope, LogNotifier, StorageDriver } from '@rrharvey/whorl-log'
import {
  inlineText,
  recoverAbandonedRequests,
  resumeTurn,
  runTurn,
  type TurnResult,
} from '@rrharvey/whorl-run'
import type { ToolResult } from '@rrharvey/whorl-tools'
import type { BranchReason, CommandContext } from '@rrharvey/whorl-conversation'
import type { HostOptions } from './host.js'

/**
 * The writers this server has open, one per conversation, kept for the life of
 * the process. A dev session touches a handful of conversations, so nothing is
 * swept — `close` lets them all go at once.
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
   * Closes any model request a process that died left open in this
   * conversation, before the writer is handed out.
   *
   * This server has just taken the conversation's writer, so no turn of its own
   * is running there yet. A request still open is one an earlier process sent
   * and never saw answered. Closing it lets the metrics projection count it as
   * spend that may have happened. A failure here fails the open and releases
   * the writer, because a writer handed out over a recovery that did not happen
   * would hide that spend for the life of the process.
   */
  async #recover(
    conversation: ConversationWriter,
    principal: CommandContext['principal'],
  ): Promise<ConversationWriter> {
    try {
      await recoverAbandonedRequests({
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

export interface SendMessageInput {
  readonly text: string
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
}

export type SendMessageOutcome =
  | { readonly ok: true; readonly runId: string; readonly head: string; readonly seq: number }
  | { readonly ok: false; readonly reason: 'stale-head'; readonly actualHead?: string | undefined }
  | { readonly ok: false; readonly reason: 'deleted' }

/**
 * Appends the message — or, with `fork`, cuts a branch at an older node and
 * appends there — and starts a run, then answers without waiting for it. The
 * message is on disk by the time this returns; what the run does next shows
 * up in the conversation's recorded events, which is where the UI reads it
 * from.
 */
export async function sendMessage(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions,
  scope: ConversationScope,
  context: CommandContext,
  input: SendMessageInput,
): Promise<SendMessageOutcome> {
  const conversation = await writers.writer(scope, context.principal)
  const draft = {
    ...context,
    expectedHeadNodeId: input.expectedHeadNodeId,
    role: 'user' as const,
    parts: [inlineText(input.text, ['user-content'])],
  }
  const asked =
    input.fork === undefined
      ? await conversation.appendMessage(draft)
      : await conversation.createBranch({
          ...draft,
          fromNodeId: input.fork.fromNodeId,
          reason: input.fork.reason,
        })
  if (!asked.ok) {
    return asked.reason === 'stale-head'
      ? { ok: false, reason: 'stale-head', actualHead: asked.actualHead }
      : { ok: false, reason: 'deleted' }
  }

  const startedRunId = runId(`run_${ulid()}`)
  const turn = runTurn({
    driver,
    conversation,
    // `system` because the run is not the person typing — it is what the
    // message caused. `causedBy` is the message itself, which is what ties
    // the run to the row above it in the stream.
    context: { ...context, initiator: 'system', causedBy: asked.eventId },
    renderer: host.renderer,
    adapter: host.adapter,
    model: host.model,
    sampling: host.sampling,
    ...(host.stepSettings === undefined ? {} : { stepSettings: host.stepSettings }),
    assembly: host.assembly,
    ...(host.tools === undefined ? {} : { tools: host.tools }),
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
 * Submits a client's result for a run suspended on a client-side tool call,
 * and continues it if there is more to do.
 *
 * Awaited fully and returned as-is, unlike `sendMessage` above: `resumeTurn`
 * validates the submission against the log before it writes anything — a
 * stale `toolCallId`, a call that already expired, a run that is not
 * suspended at all — and none of that produces an event to read back later.
 * Firing this and forgetting it, the way a normal send does, would drop those
 * refusals on the floor; the caller has to see them.
 */
export async function resumeSuspendedCall(
  driver: StorageDriver,
  writers: ConversationWriters,
  host: HostOptions,
  scope: ConversationScope,
  context: CommandContext,
  target: RunId,
  toolCallId: ToolCallId,
  result: ToolResult,
): Promise<TurnResult> {
  const conversation = await writers.writer(scope, context.principal)
  const turn = resumeTurn({
    driver,
    conversation,
    context,
    renderer: host.renderer,
    adapter: host.adapter,
    model: host.model,
    sampling: host.sampling,
    ...(host.stepSettings === undefined ? {} : { stepSettings: host.stepSettings }),
    assembly: host.assembly,
    ...(host.tools === undefined ? {} : { tools: host.tools }),
    ...(writers.notifier === undefined ? {} : { notifier: writers.notifier }),
    runId: target,
    toolCallId,
    result,
  })
  writers.follow(turn)
  return turn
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
