/**
 * REST + a hand-rolled SSE reader/reconnect loop over `@rharvey/whorl/http`'s
 * five routes.
 *
 * `EventSource` is deliberately not used: it can't set custom query params
 * on reconnect, and this server doesn't read `Last-Event-ID` at all — the
 * resume contract is `sinceConversationSeq`/`sinceRunSeq` query params,
 * tracked from each event's own `seq` field, not from the SSE `id:` line
 * (which carries no scope tag — a client would have to inspect `data.runId`
 * anyway, so reading `seq` off the parsed envelope skips that step).
 */

import type { ClientEvent, MessageFile, UploadedFile } from '../client/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/protocol.js'
import { UNSUPPORTED_PROTOCOL } from '../client/protocol.js'
import {
  NoSuchRunError,
  RunNotRunningError,
  ConversationDeletedError,
  OtherAgentError,
  StaleHeadConflict,
  UnsupportedProtocolError,
  WhorlHttpError,
  type CancelAccepted,
  type RunStateResponse,
  type SendMessageAccepted,
  type ToolResultAccepted,
} from './types.js'
import { createResumeState } from './resume.js'

const RECONNECT_DELAY_MS = 250

export interface SubscribeHandlers {
  /** Fires before every physical connection attempt, first one included. */
  onConnecting(): void
  /** Fires once per physical connection, once catch-up is complete. */
  onCaughtUp(): void
  onEvent(event: ClientEvent): void
  /**
   * Fires for a failed connection. An `UnsupportedProtocolError` is the last
   * call: the subscription stops reconnecting after it.
   */
  onError?(error: unknown): void
}

export interface SubscriptionController {
  unsubscribe(): void
  /** Reconnects with the new run scoped in (or out); resets the run cursor, keeps the conversation cursor. */
  setRunId(runId: string | undefined): void
}

export interface Transport {
  sendMessage(params: {
    readonly text: string
    readonly expectedHeadNodeId: string | null
    readonly files?: readonly MessageFile[]
  }): Promise<SendMessageAccepted>
  uploadFile(file: FileUpload): Promise<UploadedFile>
  fetchFile(uri: string): Promise<Blob>
  answerToolCall(
    runId: string,
    params: {
      readonly toolCallId: string
      readonly result: { readonly content: string; readonly isError?: boolean }
    },
  ): Promise<ToolResultAccepted>
  decideToolCall(
    runId: string,
    params: {
      readonly toolCallId: string
      readonly decision: { readonly approved: boolean; readonly reason?: string }
    },
  ): Promise<ToolResultAccepted>
  cancelRun(runId: string): Promise<CancelAccepted>
  getRunState(runId: string): Promise<RunStateResponse>
  subscribe(handlers: SubscribeHandlers): SubscriptionController
}

async function parseJsonBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (text.length === 0) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorBody(value: unknown): string | undefined {
  return isRecord(value) && typeof value['error'] === 'string' ? value['error'] : undefined
}

/**
 * The refusal any route gives when the host cannot speak this client's
 * protocol version, or undefined for every other answer.
 */
function unsupportedProtocol(status: number, body: unknown): UnsupportedProtocolError | undefined {
  if (status !== 406 || errorBody(body) !== UNSUPPORTED_PROTOCOL || !isRecord(body))
    return undefined
  const listed = body['supported']
  const supported = Array.isArray(listed)
    ? listed.filter((version): version is number => typeof version === 'number')
    : []
  return new UnsupportedProtocolError(CLIENT_PROTOCOL_VERSION, supported)
}

/** The typed error for a refusal every route can give, or the generic one. */
function httpError(status: number, body: unknown, message: string): WhorlHttpError {
  return unsupportedProtocol(status, body) ?? new WhorlHttpError(status, body, message)
}

/**
 * A file to upload: its bytes, its media type, and the name it goes by.
 *
 * @stable
 */
export interface FileUpload {
  /** A `File` from an input or a drop, or any `Blob` or bytes. */
  readonly data: Blob | Uint8Array<ArrayBuffer>
  /** Such as `image/png`. A `File`'s own `type` is the usual value. */
  readonly mediaType: string
  readonly name?: string
}

/**
 * Headers sent on every request, the event stream included. This is where a
 * page puts the credential the server's identity resolver reads, such as
 * `{ authorization: 'Bearer ...' }`. A function is called again before every
 * request and every stream reconnect, so a refreshed token is picked up
 * without building a new client.
 *
 * @stable
 */
export type RequestHeaders =
  | Readonly<Record<string, string>>
  | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>)

export interface TransportOptions {
  readonly baseUrl: string
  readonly conversationId: string
  readonly headers?: RequestHeaders
  /** Sent on every message, for a host that serves several agents. */
  readonly agent?: string
}

export function createTransport(options: TransportOptions): Transport {
  const baseUrl = options.baseUrl.replace(/\/$/, '')

  async function requestHeaders(extra: Record<string, string> = {}): Promise<Headers> {
    const supplied = options.headers
    const base = typeof supplied === 'function' ? await supplied() : supplied
    const headers = new Headers(base)
    for (const [name, value] of Object.entries(extra)) headers.set(name, value)
    // Set last, so a supplied header of the same name cannot claim a version
    // this code does not speak.
    headers.set(CLIENT_PROTOCOL_HEADER, String(CLIENT_PROTOCOL_VERSION))
    return headers
  }

  async function post(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: await requestHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    })
    return { status: res.status, body: await parseJsonBody(res) }
  }

  async function get(path: string): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${baseUrl}${path}`, { headers: await requestHeaders() })
    return { status: res.status, body: await parseJsonBody(res) }
  }

  const conversationPath = `/conversations/${encodeURIComponent(options.conversationId)}`

  return {
    async uploadFile(file) {
      const query = file.name === undefined ? '' : `?name=${encodeURIComponent(file.name)}`
      const res = await fetch(`${baseUrl}${conversationPath}/blobs${query}`, {
        method: 'POST',
        headers: await requestHeaders({ 'content-type': file.mediaType }),
        body: file.data,
      })
      const body = await parseJsonBody(res)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 201 body
      if (res.status === 201) return body as UploadedFile
      if (res.status === 410) throw new ConversationDeletedError(options.conversationId)
      throw httpError(res.status, body, `uploadFile failed with ${res.status}`)
    },

    async fetchFile(uri) {
      const res = await fetch(
        `${baseUrl}${conversationPath}/blobs?uri=${encodeURIComponent(uri)}`,
        {
          headers: await requestHeaders(),
        },
      )
      if (res.ok) return await res.blob()
      throw httpError(res.status, await parseJsonBody(res), `fetchFile failed with ${res.status}`)
    },

    async sendMessage(params) {
      const { status, body } = await post(`/conversations/${options.conversationId}/messages`, {
        text: params.text,
        expectedHeadNodeId: params.expectedHeadNodeId,
        ...(params.files === undefined || params.files.length === 0 ? {} : { files: params.files }),
        ...(options.agent === undefined ? {} : { agent: options.agent }),
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as SendMessageAccepted
      if (status === 409 && isRecord(body) && body['error'] === 'other-agent') {
        const agent = body['agent']
        throw new OtherAgentError(typeof agent === 'string' ? agent : null)
      }
      if (status === 409 && isRecord(body)) {
        const actualHead = body['actualHead']
        throw new StaleHeadConflict(typeof actualHead === 'string' ? actualHead : null)
      }
      if (status === 410) throw new ConversationDeletedError(options.conversationId)
      throw httpError(status, body, `sendMessage failed with ${status}`)
    },

    async answerToolCall(runId, params) {
      const { status, body } = await post(`/runs/${runId}/tool-result`, {
        conversationId: options.conversationId,
        toolCallId: params.toolCallId,
        result: params.result,
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as ToolResultAccepted
      throw httpError(status, body, `answerToolCall failed with ${status}`)
    },

    async decideToolCall(runId, params) {
      const { status, body } = await post(`/runs/${runId}/tool-decision`, {
        conversationId: options.conversationId,
        toolCallId: params.toolCallId,
        decision: params.decision,
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as ToolResultAccepted
      throw httpError(status, body, `decideToolCall failed with ${status}`)
    },

    async cancelRun(runId) {
      const { status, body } = await post(`/runs/${runId}/cancel`, undefined)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as CancelAccepted
      if (status === 404 && errorBody(body) === 'not-running') throw new RunNotRunningError(runId)
      throw httpError(status, body, `cancelRun failed with ${status}`)
    },

    async getRunState(runId) {
      const { status, body } = await get(
        `/runs/${runId}?conversationId=${encodeURIComponent(options.conversationId)}`,
      )
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 200 body
      if (status === 200) return body as RunStateResponse
      if (status === 404 && errorBody(body) === 'no-such-run') throw new NoSuchRunError(runId)
      throw httpError(status, body, `getRunState failed with ${status}`)
    },

    subscribe(handlers) {
      // Separate from `currentAbort` below: this one governs the whole
      // subscription's lifetime, `currentAbort` just the physical connection
      // in flight — `setRunId` aborts only the latter, to force a reconnect
      // without ending the subscription.
      const lifecycle = new AbortController()
      // The resume positions and the duplicate filter, kept across every
      // physical connection this subscription makes.
      const resume = createResumeState()
      let currentAbort: AbortController | undefined
      // Set right before `setRunId` aborts the current connection, so the
      // reconnect loop can skip its backoff for a caller-requested switch —
      // only a connection that ended on its own (drop, error) should wait.
      let reconnectImmediately = false

      function handleFrame(raw: string): void {
        const outcome = resume.accept(raw)
        if (outcome.kind === 'caught-up') handlers.onCaughtUp()
        else if (outcome.kind === 'event') handlers.onEvent(outcome.event)
      }

      async function connectOnce(): Promise<void> {
        const controller = new AbortController()
        currentAbort = controller
        handlers.onConnecting()

        const params = new URLSearchParams()
        const query = resume.query()
        if (query.runId !== undefined) params.set('runId', query.runId)
        if (query.sinceConversationSeq !== undefined) {
          params.set('sinceConversationSeq', String(query.sinceConversationSeq))
        }
        if (query.sinceRunSeq !== undefined) params.set('sinceRunSeq', String(query.sinceRunSeq))

        let res: Response
        try {
          res = await fetch(
            `${baseUrl}/conversations/${options.conversationId}/stream?${params.toString()}`,
            { signal: controller.signal, headers: await requestHeaders() },
          )
        } catch (error) {
          if (!controller.signal.aborted) handlers.onError?.(error)
          return
        }
        // A refused stream, such as a 401 for an expired token, answers with a
        // JSON error and no events. It is reported and retried like a dropped
        // connection, so a header function that refreshes the token gets its
        // chance on the next attempt.
        //
        // A refusal of this client's protocol version is the exception. No
        // retry can fix it, so the subscription stops for good.
        if (!res.ok) {
          const failed = httpError(
            res.status,
            await parseJsonBody(res),
            `stream failed with ${res.status}`,
          )
          if (!controller.signal.aborted) handlers.onError?.(failed)
          if (failed instanceof UnsupportedProtocolError) lifecycle.abort()
          return
        }
        const body = res.body
        if (body === null) {
          if (!controller.signal.aborted)
            handlers.onError?.(new Error('stream response had no body'))
          return
        }

        const reader = body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        try {
          for (;;) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- reading one live stream, one chunk at a time
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let boundary = buffer.indexOf('\n\n')
            while (boundary !== -1) {
              handleFrame(buffer.slice(0, boundary))
              buffer = buffer.slice(boundary + 2)
              boundary = buffer.indexOf('\n\n')
            }
          }
        } catch (error) {
          if (!controller.signal.aborted) handlers.onError?.(error)
        }
      }

      async function loop(): Promise<void> {
        // `lifecycle.signal.aborted` flips from outside this loop, via
        // `unsubscribe()` — the linter can't see that, but the loop re-reads
        // it every iteration.
        // oxlint-disable-next-line eslint/no-unmodified-loop-condition
        while (!lifecycle.signal.aborted) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- sequential reconnect loop by design
          await connectOnce()
          if (lifecycle.signal.aborted) return
          if (reconnectImmediately) {
            reconnectImmediately = false
            continue
          }
          // oxlint-disable-next-line eslint/no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAY_MS))
        }
      }
      void loop()

      return {
        unsubscribe() {
          lifecycle.abort()
          currentAbort?.abort()
        },
        setRunId(runId) {
          if (!resume.watchRun(runId)) return
          reconnectImmediately = true
          currentAbort?.abort()
        },
      }
    },
  }
}
