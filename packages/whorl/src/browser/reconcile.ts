/**
 * Provisional progress, superseded by a durable snapshot — one mechanism for
 * both kinds of thing this applies to.
 *
 * `model.output.delta` streams a model's answer token-by-token, but is never
 * reconciled server-side against the `message.appended` that eventually
 * carries the full text. The client does that itself: deltas are never
 * replayed on reconnect, so the durable message is what settles the text.
 * A tool call has the same shape of problem: `tool.call.*`
 * events stream its lifecycle, and the assistant message that requested it
 * never carries the outcome — the result shows up later as its own
 * tool-role message. Both are "something in flight, until a durable event
 * says it's done," tracked here the same way.
 *
 * Deltas correlate to their durable outcome by `runId`/`stepId` on the
 * envelope, so that clearing is purely event-driven (`applyClientEvent`).
 * Tool calls correlate to the *rendered* conversation instead
 * (`reconcileAgainstTree`) — a pending call is only cleared once its outcome
 * is actually visible in the tree, which is what a "pending tool calls" UI
 * list should track.
 */

import type { ClientContent, ClientEvent } from '../client/index.js'
import type { EventId, JsonValue, RunId, StepId, ToolCallId } from '../events/index.js'
import type { ConversationTree } from './fold.js'

const MODEL_OUTPUT_DELTA = 'model.output.delta'
const MODEL_RESPONSE_COMPLETED = 'model.response.completed'
const MODEL_RESPONSE_FAILED = 'model.response.failed'
const TOOL_CALL_REQUESTED = 'tool.call.requested'
const TOOL_CALL_STARTED = 'tool.call.started'
const TOOL_CALL_AUTHORIZED = 'tool.call.authorized'
const TOOL_CALL_DENIED = 'tool.call.denied'
const TOOL_CALL_COMPLETED = 'tool.call.completed'
const TOOL_CALL_FAILED = 'tool.call.failed'
const TOOL_CALL_EXPIRED = 'tool.call.expired'
const MESSAGE_APPENDED = 'message.appended'
const RUN_PROGRESS = 'run.progress'
const RUN_PAUSED = 'run.paused'
const RUN_COMPLETED = 'run.completed'
const RUN_FAILED = 'run.failed'
const RUN_CANCELLED = 'run.cancelled'

/**
 * The text streamed so far for one answer, before its durable event arrives.
 *
 * @internal
 */
export interface DeltaProgress {
  readonly anchorId: EventId
  readonly runId: RunId
  readonly stepId?: StepId
  /** Accumulated in `deltaIndex` order. A gap is legal (coalescing or a drop) and is not treated as an error. */
  readonly text: string
  readonly lastIndex: number
}

/**
 * The last thing that happened to a tool call.
 *
 * @stable
 */
export type ToolCallStatus =
  | 'requested'
  | 'started'
  | 'authorized'
  | 'denied'
  | 'completed'
  | 'failed'
  | 'expired'

/**
 * Where one tool call stands, as far as the client has seen.
 *
 * @stable
 */
export interface ToolCallProgress {
  readonly toolCallId: ToolCallId
  readonly runId?: RunId
  readonly name?: string
  readonly status: ToolCallStatus
  readonly arguments?: ClientContent
  /**
   * The last progress the tool sent, in whatever shape the host's tool writes.
   * Absent until it sends some. It is a hint for display: the host may drop
   * any of it.
   */
  readonly progress?: JsonValue
}

/**
 * The last thing a hook, a reply check or a resolver said it was doing.
 *
 * @internal
 */
export interface RunProgressState {
  readonly runId: RunId
  readonly data: JsonValue
}

/**
 * What the client shows ahead of the log: streamed text, tool calls still in
 * flight, and what the run last said it was doing.
 *
 * @internal
 */
export interface ReconciledState {
  readonly deltas: ReadonlyMap<EventId, DeltaProgress>
  readonly toolCalls: ReadonlyMap<ToolCallId, ToolCallProgress>
  /** Absent until something outside a tool call sends some, and once it is out of date. */
  readonly progress?: RunProgressState
}

export const EMPTY_RECONCILED: ReconciledState = { deltas: new Map(), toolCalls: new Map() }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function applyDelta(state: ReconciledState, event: ClientEvent): ReconciledState {
  const payload = event.payload
  if (!isRecord(payload)) return state
  const anchorId = payload['anchorId']
  const deltaIndex = payload['deltaIndex']
  const text = payload['text']
  if (
    typeof anchorId !== 'string' ||
    typeof deltaIndex !== 'number' ||
    typeof text !== 'string' ||
    event.runId === undefined
  ) {
    return state
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- shape-checked above
  const anchor = anchorId as EventId
  const existing = state.deltas.get(anchor)
  const next: DeltaProgress = {
    anchorId: anchor,
    runId: event.runId,
    ...(event.stepId === undefined ? {} : { stepId: event.stepId }),
    text: (existing?.text ?? '') + text,
    lastIndex: deltaIndex,
  }
  return {
    ...withoutProgress(state, event.runId),
    deltas: new Map(state.deltas).set(anchor, next),
  }
}

/**
 * Drops the run's progress, because something newer says what the run is doing.
 * With no `runId`, drops whatever is held.
 */
function withoutProgress(state: ReconciledState, runId?: RunId): ReconciledState {
  if (state.progress === undefined) return state
  if (runId !== undefined && runId !== state.progress.runId) return state
  const { progress: _dropped, ...rest } = state
  return rest
}

/** A model response landing (successfully or not) means every delta for its step is now superseded. */
function clearDeltasForStep(state: ReconciledState, event: ClientEvent): ReconciledState {
  if (event.runId === undefined) return state
  const deltas = new Map(state.deltas)
  for (const [anchor, progress] of deltas) {
    const sameRun = progress.runId === event.runId
    const sameStep =
      progress.stepId === undefined ||
      event.stepId === undefined ||
      progress.stepId === event.stepId
    if (sameRun && sameStep) deltas.delete(anchor)
  }
  return deltas.size === state.deltas.size ? state : { ...state, deltas }
}

function upsertToolCall(
  state: ReconciledState,
  id: ToolCallId,
  update: Partial<Omit<ToolCallProgress, 'toolCallId'>> & { readonly status: ToolCallStatus },
  runId: RunId | undefined,
): ReconciledState {
  const existing = state.toolCalls.get(id)
  const mergedRunId = runId ?? existing?.runId
  const mergedName = update.name ?? existing?.name
  const mergedArguments = update.arguments ?? existing?.arguments
  const mergedProgress = update.progress === undefined ? existing?.progress : update.progress
  const next: ToolCallProgress = {
    toolCallId: id,
    ...(mergedRunId === undefined ? {} : { runId: mergedRunId }),
    ...(mergedName === undefined ? {} : { name: mergedName }),
    ...(mergedArguments === undefined ? {} : { arguments: mergedArguments }),
    status: update.status,
    ...(mergedProgress === undefined ? {} : { progress: mergedProgress }),
  }
  return { ...state, toolCalls: new Map(state.toolCalls).set(id, next) }
}

/**
 * Keeps the latest progress: on its call when a tool sent it, and beside the
 * run when a hook, a reply check or a resolver did.
 */
function applyProgress(state: ReconciledState, event: ClientEvent): ReconciledState {
  const { payload, runId, toolCallId } = event
  if (runId === undefined || !isRecord(payload) || payload['data'] === undefined) return state
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- parsed from a JSON frame
  const data = payload['data'] as JsonValue
  return toolCallId === undefined
    ? { ...state, progress: { runId, data } }
    : applyCallProgress(state, toolCallId, data, runId)
}

/**
 * Keeps the latest progress on its call, and adds the call when this state does
 * not hold it yet.
 *
 * Progress usually arrives first. It goes straight to the client, while the
 * call's own events wait for the host to write them, which for a read-only tool
 * is after the call has ended. The assistant message fills in the name and
 * arguments. Progress for a call whose result is already in the tree adds an
 * entry that `reconcileAgainstTree` drops in the same step.
 */
function applyCallProgress(
  state: ReconciledState,
  toolCallId: ToolCallId,
  data: JsonValue,
  runId: RunId,
): ReconciledState {
  // A call that reports is running, unless its outcome got here first.
  const completed = state.toolCalls.get(toolCallId)?.status === 'completed'
  return upsertToolCall(
    state,
    toolCallId,
    { status: completed ? 'completed' : 'started', progress: data },
    runId,
  )
}

/**
 * Folds one `ClientEvent` into provisional state. Handles deltas fully
 * (accumulation and clearing); handles tool-call status transitions, but
 * leaves *removing* a resolved call to `reconcileAgainstTree`.
 */
export function applyClientEvent(state: ReconciledState, event: ClientEvent): ReconciledState {
  switch (event.type) {
    case MODEL_OUTPUT_DELTA:
      return applyDelta(state, event)
    case MODEL_RESPONSE_COMPLETED:
    case MODEL_RESPONSE_FAILED:
      return clearDeltasForStep(state, event)
    case RUN_PROGRESS:
      return applyProgress(state, event)
    // The answer, or the message that asks for tool calls, takes the place of
    // whatever was being done to get there.
    case MESSAGE_APPENDED:
      return isRecord(event.payload) && event.payload['role'] === 'assistant'
        ? withoutProgress(state)
        : state
    case RUN_PAUSED:
    case RUN_COMPLETED:
    case RUN_FAILED:
    case RUN_CANCELLED:
      return withoutProgress(state, event.runId)
    case TOOL_CALL_REQUESTED: {
      if (event.toolCallId === undefined) return state
      const payload = event.payload
      const name =
        isRecord(payload) && typeof payload['name'] === 'string' ? payload['name'] : undefined
      const args =
        isRecord(payload) && isRecord(payload['arguments'])
          ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ClientEvent payloads are shape-checked, not statically typed
            (payload['arguments'] as unknown as ClientContent)
          : undefined
      return upsertToolCall(
        state,
        event.toolCallId,
        {
          status: 'requested',
          ...(name === undefined ? {} : { name }),
          ...(args === undefined ? {} : { arguments: args }),
        },
        event.runId,
      )
    }
    case TOOL_CALL_STARTED:
      return event.toolCallId === undefined
        ? state
        : upsertToolCall(state, event.toolCallId, { status: 'started' }, event.runId)
    case TOOL_CALL_AUTHORIZED:
      return event.toolCallId === undefined
        ? state
        : upsertToolCall(state, event.toolCallId, { status: 'authorized' }, event.runId)
    case TOOL_CALL_COMPLETED:
      return event.toolCallId === undefined
        ? state
        : upsertToolCall(state, event.toolCallId, { status: 'completed' }, event.runId)
    // `denied`/`failed`/`expired` mean the call never produced a result, so
    // unlike `completed` there is no eventual tool-role message to wait for
    // — drop them here instead of leaving them for `reconcileAgainstTree`,
    // which would otherwise never see anything land and hold them forever.
    case TOOL_CALL_DENIED:
    case TOOL_CALL_FAILED:
    case TOOL_CALL_EXPIRED: {
      if (event.toolCallId === undefined || !state.toolCalls.has(event.toolCallId)) return state
      const toolCalls = new Map(state.toolCalls)
      toolCalls.delete(event.toolCallId)
      return { ...state, toolCalls }
    }
    default:
      return state
  }
}

/** An assistant message whose `toolCalls` array names `id`, if one has landed. */
function requestedCall(
  tree: ConversationTree,
  id: ToolCallId,
): { readonly name: string; readonly arguments: ClientContent } | undefined {
  for (const node of tree.nodes.values()) {
    const call = node.toolCalls?.find((candidate) => candidate.toolCallId === id)
    if (call !== undefined) return call
  }
  return undefined
}

/** A tool-role message answering `id`, if its outcome has landed. */
function outcomeLanded(tree: ConversationTree, id: ToolCallId): boolean {
  for (const node of tree.nodes.values()) {
    if (node.toolCallId === id) return true
  }
  return false
}

/**
 * Reconciles pending tool calls against the rendered tree.
 *
 * The assistant message that *requested* a call landing does not resolve
 * it — that's exactly the moment a "pending tool calls" UI needs to show
 * it, most often client-side tools waiting on a human. It only refreshes
 * `name`/`arguments` from that authoritative node. A call is only dropped
 * once its *outcome* — a tool-role message naming it — has landed.
 *
 * Deltas are not touched here — see `clearDeltasForStep`, called from
 * `applyClientEvent`, which does not need the tree.
 */
export function reconcileAgainstTree(
  state: ReconciledState,
  tree: ConversationTree,
): ReconciledState {
  const toolCalls = new Map(state.toolCalls)
  let changed = false
  for (const [id, progress] of toolCalls) {
    if (outcomeLanded(tree, id)) {
      toolCalls.delete(id)
      changed = true
      continue
    }
    const requested = requestedCall(tree, id)
    if (
      requested !== undefined &&
      (progress.name !== requested.name || progress.arguments !== requested.arguments)
    ) {
      toolCalls.set(id, { ...progress, name: requested.name, arguments: requested.arguments })
      changed = true
    }
  }
  return changed ? { ...state, toolCalls } : state
}

/**
 * What survives into a new physical connection. Call it every time one is
 * made, the first one included.
 *
 * Streamed text goes, because deltas have no `seq` and are never replayed, so
 * what the last connection streamed may have holes. The watched run's tool
 * calls stay. They come from durable events, and the new connection resumes
 * after the last of those, so a dropped call would never be sent again. The
 * calls of any other run go, because the client no longer hears how they end.
 * Watching that run again replays it from its start.
 *
 * The watched run's progress stays too. Each report stands on its own, unlike a
 * piece of text, and what ends it is a durable event or the next delta.
 * The client opens a new connection itself right after a send, just when the
 * turn starts to say what it is doing.
 */
export function resetOnReconnect(
  state: ReconciledState,
  watchedRunId: string | undefined,
): ReconciledState {
  const kept = [...state.toolCalls].filter(
    ([, call]) => call.runId !== undefined && call.runId === watchedRunId,
  )
  const { progress } = state
  return {
    deltas: EMPTY_RECONCILED.deltas,
    toolCalls: new Map(kept),
    ...(progress === undefined || progress.runId !== watchedRunId ? {} : { progress }),
  }
}
