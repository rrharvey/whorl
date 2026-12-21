/**
 * Giving up on a suspended call that waited too long.
 *
 * A run that suspends on a client-side tool waits for a client that may never
 * come back. Without a way to give up, those runs accumulate forever — which is
 * what `tool.call.expired` exists to stop.
 *
 * There are two ways to reach it, and they must leave the same state behind.
 * One is a resume that arrives after the deadline and is refused. The other is
 * a host going looking for calls nobody ever answered. Both end here, so
 * neither can drift from the other.
 */

import type { CommandContext, ConversationWriter } from '../conversation/index.js'
import type { DurableEvent, RunId, ToolCallId } from '../events/index.js'
import type { ConversationScope, LogNotifier, StorageDriver } from '../log/index.js'
import { suspensionTimeoutMs, type ToolDeclaration } from '../tools/index.js'
import {
  TOOL_CALL_EXPIRED,
  TOOL_CALL_EXPIRED_VERSION,
  RUN_PAUSED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
  type ToolCallExpiredPayload,
} from './events.js'
import { failRun } from './loop.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import { openRun } from './writer.js'

/**
 * A suspended call, how long it has waited, and the deadline it is measured
 * against. Not necessarily expired — {@link isExpired} is what says that.
 *
 * @advanced
 */
export interface SuspensionWait {
  readonly runId: RunId
  readonly toolCallId: ToolCallId
  /** The tool the model asked for. */
  readonly name: string
  /**
   * How long the call actually waited: from when it started for a
   * client-side tool, or from when the run paused for an approval.
   */
  readonly waitedMs: number
  /** The deadline it was measured against, after the three layers were resolved. */
  readonly timeoutMs: number
  /** The step the run suspended on, for the failure it records. */
  readonly stepIndex: number
}

/**
 * What expiring a suspended tool call needs: the driver and a writer the caller already holds.
 *
 * @advanced
 */
export interface ExpireRequest {
  readonly driver: StorageDriver
  /**
   * A writer the caller already holds. Never opened here: opening one takes over from
   * whoever has it, and a host sweeping its own conversations is the most
   * likely holder.
   */
  readonly conversation: ConversationWriter
  readonly expired: SuspensionWait
  readonly context: CommandContext
  readonly notifier?: LogNotifier
}

/**
 * The message both paths report, so one wording describes one situation.
 *
 * @internal
 */
export function expiryMessage(expired: SuspensionWait): string {
  return `${expired.name} waited ${expired.waitedMs}ms against a ${expired.timeoutMs}ms suspension timeout`
}

/**
 * Whether a wait is over its deadline. Exactly the deadline is not, the way a deadline reads.
 *
 * @internal
 */
export function isExpired(wait: SuspensionWait): boolean {
  return wait.waitedMs > wait.timeoutMs
}

/**
 * What a run is waiting on right now, from its own stream, or nothing when it
 * is not suspended.
 *
 * Both a resume and a sweep measure through here, so neither can pick a
 * different clock or a different deadline from the other. For a client-side
 * tool the clock is the moment the call started, not the moment the run
 * paused: those differ by however many earlier calls in the same batch ran
 * first, and a call should be measured from when it began waiting. A call
 * waiting for approval never started, so its clock is the moment the run
 * paused.
 *
 * @internal
 */
export function measureSuspension(
  runId: RunId,
  events: readonly DurableEvent[],
  tools: readonly ToolDeclaration[],
  defaultSuspensionTimeoutMs: number | undefined,
  now: () => number,
): SuspensionWait | undefined {
  const state = reconcile(runId, events)
  if (state.pausedToolCallId === undefined || state.pausedHead === undefined) return undefined

  const paused = state.pausedToolCallId
  const waiting = state.pausedFor === 'approval' ? awaitingApproval(events, paused) : undefined
  const dangling = state.dangling.find((call) => call.toolCallId === paused)
  const name = waiting?.name ?? dangling?.name
  if (name === undefined) return undefined

  const since =
    waiting?.since ??
    events.find((event) => event.type === TOOL_CALL_STARTED && event.toolCallId === paused)?.ts
  const declaration = tools.find((tool) => tool.name === name)
  return {
    runId,
    toolCallId: paused,
    name,
    waitedMs: since === undefined ? 0 : now() - since,
    timeoutMs: suspensionTimeoutMs(declaration?.suspensionTimeoutMs, defaultSuspensionTimeoutMs),
    stepIndex: state.lastStepIndex,
  }
}

/**
 * The tool a call waiting for approval names, from its `tool.call.requested`,
 * and when the run paused on it. `undefined` when the request is unreadable.
 */
function awaitingApproval(
  events: readonly DurableEvent[],
  toolCallId: ToolCallId,
): { readonly name: string; readonly since: number | undefined } | undefined {
  const requested = events.find(
    (event) => event.type === TOOL_CALL_REQUESTED && event.toolCallId === toolCallId,
  )
  const payload: unknown = requested?.payload
  if (typeof payload !== 'object' || payload === null) return undefined
  const name = 'name' in payload ? payload.name : undefined
  if (typeof name !== 'string') return undefined
  const paused = events.findLast(
    (event) => event.type === RUN_PAUSED && event.toolCallId === toolCallId,
  )
  return { name, since: paused?.ts }
}

/**
 * Which conversation to look in for suspended tool calls past their timeout.
 *
 * @advanced
 */
export interface ExpiredSuspensionQuery {
  readonly driver: StorageDriver
  readonly scope: ConversationScope
  /** The same declarations a turn runs with — a tool's own `suspensionTimeoutMs` wins from here. */
  readonly tools?: readonly ToolDeclaration[]
  /** The host's default. Under it sits the framework's, so there is always an answer. */
  readonly defaultSuspensionTimeoutMs?: number
  readonly now?: () => number
}

/**
 * Every suspended call under one conversation that has waited past its
 * deadline.
 *
 * This is the half a sweep needs that resume never did: nothing arrives to
 * prompt it, so somebody has to go and look. It only reads — no writer is
 * opened and no writer is taken over — so it is safe to ask from anywhere, and
 * {@link expireSuspension} does the writing through a writer the caller already
 * holds. Same split as the deletion gate, and for the same reason.
 *
 * A run that has already expired is not returned, because expiring it ended it
 * and an ended run is suspended on nothing. So a host may ask on a timer
 * without writing an event every time it asks.
 *
 * Sub-runs are included. A compaction that suspends on a client-side tool is as
 * stuck as any other run, and its stream is under the same conversation.
 *
 * @advanced
 */
export async function findExpiredSuspensions(
  query: ExpiredSuspensionQuery,
): Promise<readonly SuspensionWait[]> {
  const now = query.now ?? Date.now
  const tools = query.tools ?? []
  const streams = await query.driver.listStreams(query.scope)
  const expired: SuspensionWait[] = []

  for (const stream of streams) {
    if (stream.scope !== 'run') continue
    // One stream at a time. This reads each run in full, and doing every run at
    // once would turn a periodic check into a load spike.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(query.driver, stream)
    const wait = measureSuspension(
      stream.runId,
      events,
      tools,
      query.defaultSuspensionTimeoutMs,
      now,
    )
    if (wait !== undefined && isExpired(wait)) expired.push(wait)
  }
  return expired
}

/**
 * The code a run's failure carries when its suspension ran out.
 *
 * @internal
 */
export const SUSPENSION_EXPIRED = 'suspension-expired'

/**
 * Records that a suspended call gave up, and ends the run it was holding.
 *
 * Two writes, in this order. `tool.call.expired` goes on the conversation
 * stream, which is where a conversation-scoped fact about a run belongs and
 * where every reader of the tree meets it. Then the run's own stream gets a
 * `run.failed`, because a run whose suspension ran out is over and its stream
 * is the only place that says so.
 *
 * The second write is what makes expiry visible. Without it a run stream ends
 * on `run.paused` forever: `reconcile` still reports the call as suspended,
 * anything asking for a run's state still answers "paused", and a search for
 * runs with an open span keeps returning it. All three read the run stream, and
 * none of them would ever see a conversation-scoped event.
 *
 * It also makes expiry idempotent without anything having to check. Once the
 * run reads as finished there is no suspension left to expire, so a second
 * resume is turned away as `not-paused` and a second sweep does not see it at
 * all.
 *
 * The order is the safe one. If the process dies between the two writes, the
 * call is expired and the run stream still ends on `run.paused` — which is
 * exactly the state this build had before the second write existed, so a crash
 * costs visibility and never correctness.
 *
 * Opening the run stream here is deliberate, and it is the one place this
 * differs from `resumeTurn`'s rule that validation opens nothing. That rule
 * protects a resume that turns out to be *wrong* from taking over from a process that
 * was in the right. An expiry is not that: it is a decision that the run is
 * over, and a stalled process waking up to continue an expired call is exactly
 * what should have its next write rejected.
 *
 * @advanced
 */
export async function expireSuspension(request: ExpireRequest): Promise<void> {
  const payload: ToolCallExpiredPayload = {
    name: request.expired.name,
    runId: request.expired.runId,
    waitedMs: request.expired.waitedMs,
    timeoutMs: request.expired.timeoutMs,
  }
  await request.conversation.recordEvent(
    TOOL_CALL_EXPIRED,
    TOOL_CALL_EXPIRED_VERSION,
    payload,
    request.context,
    // On the envelope, the way every other tool call event names its call, so
    // a client can tell which pending call expired.
    { toolCallId: request.expired.toolCallId },
  )

  const run = await openRun(request.driver, request.conversation, request.context, {
    runId: request.expired.runId,
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })
  try {
    await failRun(
      run,
      request.expired.stepIndex,
      SUSPENSION_EXPIRED,
      expiryMessage(request.expired),
    )
  } finally {
    await run.close()
  }
}
