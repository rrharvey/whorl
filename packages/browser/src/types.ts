/**
 * The wire contract for `@rharvey/whorl-http`'s five routes, hand-written.
 *
 * `@rharvey/whorl-http` exports only `createHttpHost` and its options — no
 * request/response shape is public from that package, so this file is this
 * package's own copy of the contract, kept close to `host.ts`'s route bodies.
 */

export interface SendMessageRequest {
  readonly tenantId: string
  readonly principal: string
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
  readonly tenantId: string
  readonly conversationId: string
  readonly principal: string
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
  readonly tenantId: string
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
