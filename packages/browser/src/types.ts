/**
 * The wire contract for `@rrharvey/whorl-http`'s five routes, hand-written.
 *
 * `@rrharvey/whorl-http` exports only `createHttpHost` and its options — no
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
}

export interface StreamParams {
  readonly runId?: string
  readonly sinceConversationSeq?: number
  readonly sinceRunSeq?: number
}

/** Thrown for any non-2xx response this file doesn't have a specific type for. */
export class WhorlHttpError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, body: unknown, message: string) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** `POST /conversations/:id/messages` — `409 {error: 'stale-head', actualHead}`. */
export class StaleHeadConflict extends WhorlHttpError {
  readonly actualHead: string | null

  constructor(actualHead: string | null) {
    super(409, { error: 'stale-head', actualHead }, 'stale head — a newer message already landed')
    this.actualHead = actualHead
  }
}

/**
 * `POST /conversations/:id/messages` — `410 {error: 'deleted'}`.
 *
 * Its own type rather than a generic failure, because it is the one refusal
 * retrying cannot fix. The conversation was deleted and its bytes are on their
 * way out.
 */
export class ConversationDeletedError extends WhorlHttpError {
  constructor(conversationId: string) {
    super(410, { error: 'deleted' }, `conversation ${conversationId} was deleted`)
  }
}

/** `POST /runs/:id/cancel` — `404 {error: 'not-running'}`. */
export class RunNotRunningError extends WhorlHttpError {
  constructor(runId: string) {
    super(404, { error: 'not-running' }, `run ${runId} is not running`)
  }
}

/** `GET /runs/:id` — `404 {error: 'no-such-run'}`. */
export class NoSuchRunError extends WhorlHttpError {
  constructor(runId: string) {
    super(404, { error: 'no-such-run' }, `no such run: ${runId}`)
  }
}
