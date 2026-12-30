/**
 * The public facade: everything above wired into one subscribe-based
 * object. This is what a framework adapter (React/Vue/Svelte) wraps — no
 * framework assumptions here, just `getState`/`subscribe` and plain
 * methods, following this repo's own `HttpHost`/`createHttpHost` shape
 * (interface + factory function, not a bare class).
 */

import type {
  ClientEvent,
  ClientMessageNode,
  MessageFile,
  SkillListItem,
  UploadedFile,
} from '../client/index.js'
import {
  nodeId,
  runId,
  toolCallId as toToolCallId,
  type NodeId,
  type RunId,
  type ToolCallId,
} from '../events/ids.js'
import { currentPath, pathTo, type ConversationTree } from './fold.js'
import type { JsonValue } from '../events/json.js'
import type { RunProgressState, ToolCallProgress } from './reconcile.js'
import { EMPTY_FOLDED_STATE, foldEvent, resetProvisional, type FoldedState } from './state.js'
import { createTransport, type FileUpload, type RequestHeaders } from './transport.js'
import {
  AccessDeniedError,
  NoSuchRunError,
  RunNotRunningError,
  StaleHeadConflict,
  UnsupportedProtocolError,
} from './types.js'

/**
 * Settings for {@link createConversationClient}.
 *
 * @stable
 */
export interface ConversationClientOptions {
  readonly baseUrl: string
  readonly conversationId: string
  /**
   * Sent on every request and every stream connection. The server's identity
   * resolver reads its tenant and principal from these, typically from an
   * `authorization` header. A function is called again before each request,
   * so a refreshed token is used from the next one on.
   */
  readonly headers?: RequestHeaders
  /**
   * The agent this conversation is for, on a host that serves several. Sent
   * with every message. The first message binds a new conversation to it, and
   * a message for a conversation of another agent is refused with an
   * `OtherAgentError`. Leave it out for a host that serves one agent.
   */
  readonly agent?: string
}

/**
 * The run currently answering in a conversation, as the browser client sees it.
 *
 * @stable
 */
export interface ActiveRun {
  readonly runId: RunId
  readonly finished: boolean
  readonly pausedToolCallId: ToolCallId | undefined
  /**
   * What the paused run waits for: a client-side tool's `result`, which
   * `answerToolCall` sends, or a person's `approval`, which `decideToolCall`
   * sends. `undefined` when the run is not paused.
   */
  readonly pausedFor: 'result' | 'approval' | undefined
  /**
   * The last thing a hook, a reply check or a resolver said it was doing, in
   * whatever shape the host's code writes. It goes when answer text or the
   * assistant's message arrives, and when the run pauses or ends. A tool's
   * progress is on its call in `pendingToolCalls`. It is a hint for display:
   * the host may drop any of it.
   */
  readonly progress?: JsonValue
}

/**
 * Everything the browser client knows about one conversation at a moment: the
 * connection, the messages, and the active run.
 *
 * @stable
 */
export interface ClientState {
  readonly connectionStatus: 'connecting' | 'live' | 'reconnecting' | 'closed'
  /** The current path's messages — the primary view most consumers want. */
  readonly messages: readonly ClientMessageNode[]
  /** The full tree, for advanced/branch UI. */
  readonly tree: ConversationTree
  readonly activeRun: ActiveRun | undefined
  /**
   * The active run's tool calls that have no result yet, including one that
   * waits for the user. They stay through a dropped connection.
   */
  readonly pendingToolCalls: readonly ToolCallProgress[]
  /** The active run's answer, accumulated from deltas, until the durable message supersedes it. */
  readonly streamingText: string | undefined
  /**
   * Set when the host refused this client's protocol version. The stream has
   * stopped for good and `connectionStatus` is `closed`. When its `outdated`
   * is true, the app is older than every version the host speaks, and the
   * user needs to update it.
   */
  readonly unsupportedProtocol: UnsupportedProtocolError | undefined
  /**
   * Set when the host does not let this user read the conversation, or stopped
   * letting them while it was open. The stream has stopped for good and
   * `connectionStatus` is `closed`. A new client tries again.
   */
  readonly accessDenied: AccessDeniedError | undefined
}

/**
 * Whether the run was stopped, or had already ended.
 *
 * @stable
 */
export interface CancelResult {
  readonly ok: boolean
  /**
   * Set when `ok` is false. `not-running`: the run has not ended, and the host
   * could not stop it, because another process is running it or a crash left
   * it open. `unknown`: the host has no such run.
   */
  readonly reason?: 'not-running' | 'unknown'
}

/**
 * What goes with a message beside its text.
 *
 * @stable
 */
export interface SendMessageOptions {
  /** Answer this older message and start a new branch there. Left out, the message follows the newest one. */
  readonly branchFrom?: NodeId
  /** Files already uploaded with `uploadFile`. */
  readonly files?: readonly MessageFile[]
  /**
   * A skill to call with this message, by a name `listSkills` gives. The
   * model reads the skill's instructions, then the text as its arguments.
   * `parseSkillCall` reads both out of a typed `/name arguments`. The host
   * refuses a name the user may not call with a `WhorlHttpError` of status 400.
   */
  readonly skill?: string
}

/**
 * A browser-side handle on one conversation. It sends messages, streams the
 * answers, and keeps a {@link ClientState} current.
 *
 * @stable
 */
export interface ConversationClient {
  getState(): ClientState
  subscribe(listener: (state: ClientState) => void): () => void
  /**
   * Sends the user's text, and any files uploaded with `uploadFile`, and
   * starts a run. The text may be empty when the message carries a file or
   * calls a skill.
   */
  sendMessage(text: string, options?: SendMessageOptions): Promise<{ readonly runId: RunId }>
  /**
   * The skills the user may call in this conversation, to offer in a menu. It
   * answers before the first message too, and empty when there are none. Pass
   * a skill's `name` to `sendMessage` as `skill` to call it.
   */
  listSkills(): Promise<readonly SkillListItem[]>
  /**
   * Uploads one file to the conversation, ready to send with a message. Pass
   * what it answers to `sendMessage` in `files`. A type the host does not
   * take fails with a `WhorlHttpError` of status 415, and a file over its
   * size cap with 413.
   */
  uploadFile(file: FileUpload): Promise<UploadedFile>
  /**
   * The bytes of a file a message in the conversation names, by the `uri` on
   * its content part, to show it. Answers through the host, so the caller's
   * identity headers go with it.
   */
  fetchFile(uri: string): Promise<Blob>
  answerToolCall(
    toolCallId: ToolCallId,
    result: { readonly content: string; readonly isError?: boolean },
  ): Promise<void>
  /**
   * Approves or declines the call the active run waits on, when its
   * `pausedFor` is `approval`. A `reason` on a no reaches the model.
   */
  decideToolCall(
    toolCallId: ToolCallId,
    decision: { readonly approved: boolean; readonly reason?: string },
  ): Promise<void>
  /**
   * Stops the active run, whether it is working or waiting for the user. A
   * call it waits on gets an error result, so the next message can follow.
   */
  cancelActiveRun(): Promise<CancelResult>
  /** A pure local read over the already-held tree — no server round trip. */
  viewPath(node: NodeId): readonly ClientMessageNode[]
  close(): void
}

const RUN_PAUSED = 'run.paused'
const RUN_COMPLETED = 'run.completed'
const RUN_FAILED = 'run.failed'
const RUN_CANCELLED = 'run.cancelled'
const RUN_STATUS_CHANGED = 'run.status.changed'

/** The events that end a pause, because the call it waited on was answered. */
const CALL_SETTLED: ReadonlySet<string> = new Set([
  'tool.call.authorized',
  'tool.call.denied',
  'tool.call.completed',
  'tool.call.failed',
])

/** What a `run.status.changed` event on the conversation stream says. */
interface RunStatusMarker {
  readonly runId: string
  readonly status: 'running' | 'paused' | 'finished'
  readonly toolCallId?: string
  readonly waitingFor?: 'result' | 'approval'
}

/** A paused run's reason, from a payload. Anything but `approval` means `result`. */
function pauseReason(payload: unknown): 'result' | 'approval' {
  return isRecord(payload) && payload['waitingFor'] === 'approval' ? 'approval' : 'result'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRunStatusMarker(event: ClientEvent): RunStatusMarker | undefined {
  const payload = event.payload
  if (!isRecord(payload)) return undefined
  const markedRunId = payload['runId']
  const status = payload['status']
  if (typeof markedRunId !== 'string' || markedRunId.length === 0) return undefined
  if (status !== 'running' && status !== 'paused' && status !== 'finished') return undefined
  const markedToolCallId = payload['toolCallId']
  if (markedToolCallId !== undefined && typeof markedToolCallId !== 'string') return undefined
  return {
    runId: markedRunId,
    status,
    ...(markedToolCallId === undefined ? {} : { toolCallId: markedToolCallId }),
    ...(status === 'paused' ? { waitingFor: pauseReason(payload) } : {}),
  }
}

/**
 * The run with what it last said it was doing. Never on a run that is finished
 * or waits for the user, whatever order the events came in.
 */
function withProgress(run: ActiveRun, progress: RunProgressState | undefined): ActiveRun {
  const waiting = run.finished || run.pausedToolCallId !== undefined
  return progress === undefined || progress.runId !== run.runId || waiting
    ? run
    : { ...run, progress: progress.data }
}

/** Only the fields a message names a file by. */
function namingFields(file: MessageFile): MessageFile {
  return file.name === undefined
    ? { uri: file.uri, mediaType: file.mediaType }
    : { uri: file.uri, mediaType: file.mediaType, name: file.name }
}

/**
 * Connects to one conversation on a Whorl HTTP host and returns a client that
 * keeps its state current.
 *
 * @stable
 */
export function createConversationClient(options: ConversationClientOptions): ConversationClient {
  const transport = createTransport({
    baseUrl: options.baseUrl,
    conversationId: options.conversationId,
    ...(options.headers === undefined ? {} : { headers: options.headers }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
  })

  let folded: FoldedState = EMPTY_FOLDED_STATE
  let connectionStatus: ClientState['connectionStatus'] = 'connecting'
  let unsupportedProtocol: UnsupportedProtocolError | undefined
  let accessDenied: AccessDeniedError | undefined
  let activeRun: ActiveRun | undefined
  // The head just written by our own `sendMessage`, ahead of the SSE echo —
  // read-your-writes, so a second send doesn't have to wait for the stream.
  let pendingHead: NodeId | undefined
  // The last `run.status.changed` marker seen on the conversation stream.
  // During catch-up it is only remembered, not acted on — a history full of
  // old runs would otherwise trigger one reconnect per marker. Once caught
  // up, only the final word matters.
  let latestMarker: RunStatusMarker | undefined
  const listeners = new Set<(state: ClientState) => void>()

  function applyMarker(marker: RunStatusMarker): void {
    if (activeRun !== undefined && marker.runId === activeRun.runId) {
      if (activeRun.finished) return
      if (marker.status === 'paused') {
        activeRun = {
          ...activeRun,
          pausedToolCallId:
            marker.toolCallId === undefined ? undefined : toToolCallId(marker.toolCallId),
          pausedFor: marker.waitingFor ?? 'result',
        }
      } else if (marker.status === 'finished') {
        activeRun = {
          ...activeRun,
          finished: true,
          pausedToolCallId: undefined,
          pausedFor: undefined,
        }
        subscription.setRunId(undefined)
      }
      return
    }
    // A run this client did not start — a page that reloaded mid-run, or a
    // send from another tab. Adopt it, but never over a run of our own that
    // is still going.
    if ((activeRun === undefined || activeRun.finished) && marker.status !== 'finished') {
      activeRun = {
        runId: runId(marker.runId),
        finished: false,
        pausedToolCallId:
          marker.status === 'paused' && marker.toolCallId !== undefined
            ? toToolCallId(marker.toolCallId)
            : undefined,
        pausedFor: marker.status === 'paused' ? (marker.waitingFor ?? 'result') : undefined,
      }
      subscription.setRunId(marker.runId)
    }
  }

  function computeState(): ClientState {
    const run = activeRun
    const { tree, provisional } = folded
    const deltasForRun =
      run === undefined
        ? []
        : Array.from(provisional.deltas.values()).filter((delta) => delta.runId === run.runId)
    return {
      connectionStatus,
      messages: currentPath(tree),
      tree,
      activeRun: run === undefined ? undefined : withProgress(run, provisional.progress),
      pendingToolCalls: Array.from(provisional.toolCalls.values()),
      streamingText:
        deltasForRun.length === 0 ? undefined : deltasForRun.map((d) => d.text).join(''),
      unsupportedProtocol,
      accessDenied,
    }
  }

  let cachedState = computeState()
  function emit(): void {
    cachedState = computeState()
    for (const listener of listeners) listener(cachedState)
  }

  function onEvent(event: ClientEvent): void {
    if (event.type === RUN_STATUS_CHANGED) {
      const marker = readRunStatusMarker(event)
      if (marker !== undefined) {
        latestMarker = marker
        if (connectionStatus === 'live') applyMarker(marker)
      }
    }

    const previousHead = folded.tree.head
    folded = foldEvent(folded, event)

    // Whenever the head actually moves — whether it lands exactly on our
    // own guess or moves past it (e.g. the run's own assistant reply
    // appending right after), the tree is now at least as current as any
    // guess, so it takes over. Clearing only on an exact match would leave
    // a stale `pendingHead` permanently winning over an advancing tree.
    if (folded.tree.head !== previousHead) pendingHead = undefined

    if (
      event.type === RUN_PAUSED &&
      activeRun !== undefined &&
      event.runId !== undefined &&
      event.runId === activeRun.runId
    ) {
      activeRun = {
        ...activeRun,
        pausedToolCallId: event.toolCallId,
        pausedFor: pauseReason(event.payload),
      }
    }

    // Another tab or device answered the call. Its outcome follows `run.paused`
    // on the run's own stream, so it always arrives after the pause it ends.
    if (
      CALL_SETTLED.has(event.type) &&
      event.toolCallId !== undefined &&
      event.toolCallId === activeRun?.pausedToolCallId
    ) {
      activeRun = { ...activeRun, pausedToolCallId: undefined, pausedFor: undefined }
    }

    if (
      (event.type === RUN_COMPLETED || event.type === RUN_FAILED || event.type === RUN_CANCELLED) &&
      activeRun !== undefined &&
      event.runId !== undefined &&
      event.runId === activeRun.runId
    ) {
      activeRun = {
        ...activeRun,
        finished: true,
        pausedToolCallId: undefined,
        pausedFor: undefined,
      }
      // Drops the host's tail on a finished run's stream, so a long-lived
      // page holds a run subscription only while a run is in flight.
      subscription.setRunId(undefined)
    }

    emit()
  }

  const subscription = transport.subscribe({
    onConnecting(watchedRunId) {
      connectionStatus = connectionStatus === 'connecting' ? 'connecting' : 'reconnecting'
      folded = resetProvisional(folded, watchedRunId)
      emit()
    },
    onCaughtUp() {
      connectionStatus = 'live'
      if (latestMarker !== undefined) applyMarker(latestMarker)
      emit()
    },
    onEvent,
    onError(error) {
      // Every other failure is retried by the transport. These two end the
      // subscription, so the state has to say why nothing will arrive.
      if (error instanceof UnsupportedProtocolError) unsupportedProtocol = error
      else if (error instanceof AccessDeniedError) accessDenied = error
      else return
      connectionStatus = 'closed'
      emit()
    },
  })

  async function sendMessage(
    text: string,
    sendOptions?: SendMessageOptions,
  ): Promise<{ readonly runId: RunId }> {
    const expectedHeadNodeId = sendOptions?.branchFrom ?? pendingHead ?? folded.tree.head ?? null
    // Only the fields a message names a file by, whatever else the caller's
    // objects carry, such as the size and hash an upload answered with.
    const files = (sendOptions?.files ?? []).map(namingFields)
    try {
      const accepted = await transport.sendMessage({
        text,
        expectedHeadNodeId,
        ...(files.length === 0 ? {} : { files }),
        ...(sendOptions?.skill === undefined ? {} : { skill: sendOptions.skill }),
      })
      const acceptedHead = nodeId(accepted.head)
      // The SSE echo can beat this response — event delivery is push-fed, the
      // POST is a full round trip. If the tree already holds the node we just
      // wrote, it is at least as current as this guess, and a guess set now
      // would go stale the moment the run appends its reply.
      if (!folded.tree.nodes.has(acceptedHead)) pendingHead = acceptedHead
      const started = runId(accepted.runId)
      activeRun = {
        runId: started,
        finished: false,
        pausedToolCallId: undefined,
        pausedFor: undefined,
      }
      subscription.setRunId(accepted.runId)
      emit()
      return { runId: started }
    } catch (error) {
      // Does not silently resend the caller's text — adopts the real head
      // so a caller-initiated retry succeeds, and rethrows for the caller
      // to decide what to do.
      if (error instanceof StaleHeadConflict) {
        pendingHead = error.actualHead === null ? undefined : nodeId(error.actualHead)
        emit()
      }
      throw error
    }
  }

  async function answerToolCall(
    toolCallId: ToolCallId,
    result: { readonly content: string; readonly isError?: boolean },
  ): Promise<void> {
    if (activeRun === undefined) throw new Error('no active run to answer a tool call on')
    await transport.answerToolCall(activeRun.runId, {
      toolCallId,
      result,
    })
    activeRun = { ...activeRun, pausedToolCallId: undefined, pausedFor: undefined }
    emit()
  }

  async function decideToolCall(
    toolCallId: ToolCallId,
    decision: { readonly approved: boolean; readonly reason?: string },
  ): Promise<void> {
    if (activeRun === undefined) throw new Error('no active run to decide a tool call on')
    await transport.decideToolCall(activeRun.runId, { toolCallId, decision })
    activeRun = { ...activeRun, pausedToolCallId: undefined, pausedFor: undefined }
    emit()
  }

  async function cancelActiveRun(): Promise<CancelResult> {
    const run = activeRun
    if (run === undefined) return { ok: true }
    try {
      await transport.cancelRun(run.runId)
      return { ok: true }
    } catch (error) {
      if (!(error instanceof RunNotRunningError)) throw error
      // The 404 covers a run that finished, one that never existed, and one the
      // host cannot reach. The run's own state tells them apart.
      try {
        const state = await transport.getRunState(run.runId)
        return state.finished ? { ok: true } : { ok: false, reason: 'not-running' }
      } catch (innerError) {
        if (innerError instanceof NoSuchRunError) return { ok: false, reason: 'unknown' }
        throw innerError
      }
    }
  }

  return {
    getState: () => cachedState,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    sendMessage,
    listSkills: () => transport.listSkills(),
    uploadFile: (file) => transport.uploadFile(file),
    fetchFile: (uri) => transport.fetchFile(uri),
    decideToolCall,
    answerToolCall,
    cancelActiveRun,
    viewPath: (node) => pathTo(folded.tree, node),
    close() {
      subscription.unsubscribe()
      connectionStatus = 'closed'
      emit()
    },
  }
}
