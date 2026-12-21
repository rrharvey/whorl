/**
 * Reconciling a run whose process died part-way through a tool call.
 *
 * The whole point of writing `tool.call.started` to disk before the tool
 * runs is that this file can be written at all: a run stream that holds a
 * `started` with no outcome after it is the log saying "we were about to do
 * this, and we cannot see whether it happened."
 *
 * What to do about that is not a guess. It's decided by the tool's own
 * declaration, and the declaration as it was **at the time** — which is why
 * `tool.call.started` records `effectful` and `honorsIdempotencyKey` in its
 * payload instead of leaving a reader to look up today's declaration. A tool
 * that has since flipped its promise must not change what an old dangling
 * intent means.
 *
 * Nothing here executes anything. It reads a stream and says what is owed.
 * Acting on that is the caller's, because retrying a tool means holding the
 * registry, the conversation writer, and a head to write under — and resume is
 * a submission through `expectedHeadNodeId` like every other head-touching
 * command, not a check-then-act.
 */

import {
  nodeId,
  type DurableEvent,
  type NodeId,
  type RunId,
  type StepId,
  type ToolCallId,
} from '../events/index.js'
import type { StorageDriver, StreamId } from '../log/index.js'
import {
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  STEP_STARTED,
  TOOL_CALL_AUTHORIZED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_EXPIRED,
  TOOL_CALL_FAILED,
  TOOL_CALL_STARTED,
  type PauseReason,
  type ToolCallStartedPayload,
} from './events.js'
import { readStream } from './read.js'

/**
 * What resume should do about one dangling intent.
 *
 * - `retry` — the tool honors the key, so running it again under the same key
 *   is safe and reconciles to exactly-once.
 * - `unknown-outcome` — effectful, and the key is not honored. The effect may
 *   or may not have happened, and there is no way to find out from here. The
 *   best we can promise is at-least-once with unknown-outcome detection,
 *   never exactly-once. Surface it; do not guess.
 * - `re-execute` — not effectful, so running it again costs nothing but time.
 *
 * @stable
 */
export type Reconciliation = 'retry' | 'unknown-outcome' | 're-execute'

/**
 * One call the log started and never finished.
 *
 * @stable
 */
export interface DanglingCall {
  readonly toolCallId: ToolCallId
  readonly name: string
  /** The key the intent record carried. A retry uses this one, never a fresh one. */
  readonly idempotencyKey: string
  readonly effectful: boolean
  readonly honorsIdempotencyKey: boolean
  /** The `seq` of the `tool.call.started`, so a caller can read around it. */
  readonly seq: number
  readonly reconciliation: Reconciliation
}

/**
 * How far a run got, read back from its log. A resumed run uses it to pick up
 * where the old one stopped.
 *
 * @stable
 */
export interface RunState {
  readonly runId: RunId
  /** True once `run.completed`, `run.failed`, or `run.cancelled` has landed. */
  readonly finished: boolean
  /** The highest `stepIndex` a `step.started` announced, or -1 for none. */
  readonly lastStepIndex: number
  readonly dangling: readonly DanglingCall[]
  /**
   * The call a `run.paused` is waiting on, if the most recent one is still
   * open.
   *
   * A dangling call matching this id is a suspension awaiting a client
   * result, never a crash — pass 1's `retry`/`unknown-outcome`/`re-execute`
   * logic assumes a local handler to retry against, which a client-side call
   * has none of. A dangling call that does *not* match this id is a genuine
   * crash, and that logic applies to it unchanged.
   */
  readonly pausedToolCallId: ToolCallId | undefined
  /**
   * The conversation head `run.paused` recorded, paired with
   * {@link pausedToolCallId}.
   *
   * What resume submits as `expectedHeadNodeId` on the tool node it appends —
   * read back off the log rather than re-derived from the tree, so a fork
   * that happened while suspended is caught by the same stale-head check
   * every other command uses, not a bespoke comparison.
   */
  readonly pausedHead: NodeId | undefined
  /** The `stepId` of the step `run.paused` interrupted, for `step.completed`'s refs. */
  readonly pausedStepId: StepId | undefined
  /**
   * What the pause waits for, paired with {@link pausedToolCallId}: a
   * client-side tool's `result`, or a person's `approval` of a call that has
   * not started. A call waiting for approval is never in {@link dangling},
   * because nothing about it started.
   */
  readonly pausedFor: PauseReason | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads the intent payload back off the log, where every field is `unknown`.
 *
 * A record missing `idempotencyKey` is not reconcilable — there is nothing to
 * retry under — so it is skipped rather than reconciled with a made-up key.
 * This build always writes one; a producer that did not is a producer whose
 * intent records cannot be honored, and pretending otherwise would be worse.
 */
function readIntent(payload: unknown): ToolCallStartedPayload | undefined {
  if (!isRecord(payload)) return undefined
  const key = payload['idempotencyKey']
  const name = payload['name']
  if (typeof key !== 'string' || key === '' || typeof name !== 'string') return undefined
  return {
    name,
    idempotencyKey: key,
    effectful: payload['effectful'] === true,
    honorsIdempotencyKey: payload['honorsIdempotencyKey'] === true,
  }
}

function reconciliationFor(intent: ToolCallStartedPayload): Reconciliation {
  if (!intent.effectful) return 're-execute'
  return intent.honorsIdempotencyKey ? 'retry' : 'unknown-outcome'
}

/** `run.paused`'s recorded head, read back the same defensive way as everything else here. */
function readPausedHead(payload: unknown): NodeId | undefined {
  if (!isRecord(payload)) return undefined
  const head = payload['head']
  return typeof head === 'string' && head !== '' ? nodeId(head) : undefined
}

/** `run.paused`'s reason. A log written before approvals existed has none, which means `result`. */
function readPauseReason(payload: unknown): PauseReason {
  return isRecord(payload) && payload['waitingFor'] === 'approval' ? 'approval' : 'result'
}

/**
 * Folds a run's own events into what resume needs to know.
 *
 * Pure and total, like `applyEvent` on the conversation side. It never throws
 * on log data: a fold that stops at the first record it cannot read can never
 * read past it, and the records after a bad one are the ones that say how the
 * run ended.
 *
 * @stable
 */
export function reconcile(runId: RunId, events: readonly DurableEvent[]): RunState {
  const open = new Map<ToolCallId, DanglingCall>()
  let finished = false
  let lastStepIndex = -1
  let pausedToolCallId: ToolCallId | undefined
  let pausedHead: NodeId | undefined
  let pausedStepId: StepId | undefined
  let pausedFor: PauseReason | undefined
  const clearPause = (): void => {
    pausedToolCallId = undefined
    pausedHead = undefined
    pausedStepId = undefined
    pausedFor = undefined
  }

  for (const event of events) {
    if (event.type === RUN_COMPLETED || event.type === RUN_FAILED || event.type === RUN_CANCELLED) {
      finished = true
      // A run that ended is not waiting on anything, whatever it was waiting on
      // before. Leaving the pause set would say a finished run is still holding
      // a call open, and a resume would take that at its word and try again.
      // `dangling` is deliberately not cleared with it: a run really can end
      // with a call whose result never got written, and that is the gap
      // reconciliation exists to find.
      clearPause()
      continue
    }
    if (event.type === STEP_STARTED) {
      const index = isRecord(event.payload) ? event.payload['stepIndex'] : undefined
      if (typeof index === 'number' && index > lastStepIndex) lastStepIndex = index
      continue
    }
    if (event.type === RUN_PAUSED) {
      pausedToolCallId = event.toolCallId
      pausedHead = readPausedHead(event.payload)
      pausedStepId = event.stepId
      pausedFor = readPauseReason(event.payload)
      continue
    }

    const call = event.toolCallId
    if (call === undefined) continue

    // A decision ends a wait for approval. A yes is followed by the call's
    // own started and outcome events, which the rest of this fold reads.
    if (
      (event.type === TOOL_CALL_AUTHORIZED || event.type === TOOL_CALL_DENIED) &&
      call === pausedToolCallId &&
      pausedFor === 'approval'
    ) {
      clearPause()
      continue
    }

    if (event.type === TOOL_CALL_STARTED) {
      const intent = readIntent(event.payload)
      if (intent === undefined) continue
      open.set(call, {
        toolCallId: call,
        name: intent.name,
        idempotencyKey: intent.idempotencyKey,
        effectful: intent.effectful,
        honorsIdempotencyKey: intent.honorsIdempotencyKey,
        seq: event.durability === 'durable' ? event.seq : 0,
        reconciliation: reconciliationFor(intent),
      })
      continue
    }
    // Any of the three closes it. `expired` arrives on the conversation stream
    // rather than this one, but a caller that folded both together should get
    // the same answer, so it is handled here too.
    if (
      event.type === TOOL_CALL_COMPLETED ||
      event.type === TOOL_CALL_FAILED ||
      event.type === TOOL_CALL_EXPIRED
    ) {
      open.delete(call)
      if (call === pausedToolCallId) clearPause()
    }
  }

  return {
    runId,
    finished,
    lastStepIndex,
    dangling: [...open.values()],
    pausedToolCallId,
    pausedHead,
    pausedStepId,
    pausedFor,
  }
}

/**
 * Reads a run's stream and reconciles it.
 *
 * A finished run can still hold a dangling call — a crash between the tool
 * running and its outcome being flushed, with the outcome lost because it was
 * sitting in an unflushed batch. So `finished` and `dangling` are two
 * separate answers, and a caller has to look at both.
 *
 * @internal
 */
export async function reconcileRun(
  driver: StorageDriver,
  stream: StreamId & { readonly runId: RunId },
): Promise<RunState> {
  return reconcile(stream.runId, await readStream(driver, stream))
}
