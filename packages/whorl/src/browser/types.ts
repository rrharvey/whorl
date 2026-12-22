/**
 * The wire contract for `@rharvey/whorl/http`'s five routes, hand-written.
 *
 * `@rharvey/whorl/http` exports only `createHttpHost` and its options — no
 * request/response shape is public from that package, so this file is this
 * package's own copy of the contract, kept close to `host.ts`'s route bodies.
 */

/**
 * No request carries a tenant or a principal. The server learns both from its
 * identity resolver, which reads the headers set with the `headers` option.
 */
export interface SendMessageRequest {
  readonly text: string
  /** The key is always sent. `null` claims "this conversation is empty." */
  readonly expectedHeadNodeId: string | null
  /**
   * The agent this message is for, on a host that serves several. The first
   * message binds a new conversation to it. Left out, the host's default agent
   * serves the conversation.
   */
  readonly agent?: string
}

export interface SendMessageAccepted {
  readonly runId: string
  readonly head: string
  readonly seq: number
}

export interface ToolResultRequest {
  readonly conversationId: string
  readonly toolCallId: string
  readonly result: { readonly content: string; readonly isError?: boolean }
}

export interface ToolResultAccepted {
  readonly runId: string
}

export interface CancelAccepted {
  readonly runId: string
}

export interface RunStateResponse {
  readonly runId: string
  readonly finished: boolean
  readonly pausedToolCallId: string | null
  /** What the paused run waits for. `null` when it is not paused. */
  readonly waitingFor: 'result' | 'approval' | null
}

export interface StreamParams {
  readonly runId?: string
  readonly sinceConversationSeq?: number
  readonly sinceRunSeq?: number
}

/**
 * Thrown for any non-2xx response this file doesn't have a specific type for.
 *
 * @stable
 */
export class WhorlHttpError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, body: unknown, message: string) {
    super(message)
    this.status = status
    this.body = body
  }
}

/**
 * `POST /conversations/:id/messages` — `409 {error: 'stale-head', actualHead}`.
 *
 * @stable
 */
export class StaleHeadConflict extends WhorlHttpError {
  readonly actualHead: string | null

  constructor(actualHead: string | null) {
    super(409, { error: 'stale-head', actualHead }, 'stale head — a newer message already landed')
    this.actualHead = actualHead
  }
}

/**
 * `409 {error: 'other-agent', agent}`: the conversation belongs to an agent
 * other than the one this message named, or one this host does not serve.
 * `agent` is the conversation's agent, or null for one with no binding.
 * Retrying the same request cannot succeed.
 *
 * @stable
 */
export class OtherAgentError extends WhorlHttpError {
  readonly agent: string | null

  constructor(agent: string | null) {
    super(
      409,
      { error: 'other-agent', agent },
      `the conversation belongs to agent ${agent ?? '(none)'}`,
    )
    this.agent = agent
  }
}

/**
 * `POST /conversations/:id/messages` — `410 {error: 'deleted'}`.
 *
 * Its own type rather than a generic failure, because it is the one refusal
 * retrying cannot fix. The conversation was deleted and its bytes are on their
 * way out.
 *
 * @stable
 */
export class ConversationDeletedError extends WhorlHttpError {
  constructor(conversationId: string) {
    super(410, { error: 'deleted' }, `conversation ${conversationId} was deleted`)
  }
}

/**
 * Any route — `403 {error: 'access-denied'}`.
 *
 * The host knows who the caller is and does not let them do this to this
 * conversation. The stream stops reconnecting after it.
 *
 * @stable
 */
export class AccessDeniedError extends WhorlHttpError {
  constructor() {
    super(403, { error: 'access-denied' }, 'the host denied access to this conversation')
  }
}

/**
 * `POST /runs/:id/cancel` — `404 {error: 'not-running'}`.
 *
 * @stable
 */
export class RunNotRunningError extends WhorlHttpError {
  constructor(runId: string) {
    super(404, { error: 'not-running' }, `run ${runId} is not running`)
  }
}

/**
 * Any route — `406 {error: 'unsupported-protocol', supported}`.
 *
 * The host cannot speak the protocol version this client sends. Retrying
 * cannot fix it, so the stream stops reconnecting. `outdated` says which side
 * is behind: true when every version the host speaks is newer than this
 * client's, which means the app needs an update.
 *
 * @stable
 */
export class UnsupportedProtocolError extends WhorlHttpError {
  /** The version this client sent. */
  readonly protocol: number
  /** Every version the host can speak. */
  readonly supported: readonly number[]
  readonly outdated: boolean

  constructor(protocol: number, supported: readonly number[]) {
    super(
      406,
      { error: 'unsupported-protocol', supported },
      `the host does not speak protocol ${protocol}; it speaks ${supported.join(', ')}`,
    )
    this.protocol = protocol
    this.supported = supported
    this.outdated = supported.length > 0 && supported.every((version) => version > protocol)
  }
}

/**
 * `GET /runs/:id` — `404 {error: 'no-such-run'}`.
 *
 * @stable
 */
export class NoSuchRunError extends WhorlHttpError {
  constructor(runId: string) {
    super(404, { error: 'no-such-run' }, `no such run: ${runId}`)
  }
}
