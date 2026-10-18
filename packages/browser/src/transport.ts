/**
 * REST + a hand-rolled SSE reader/reconnect loop over `@rharvey/whorl-http`'s
 * five routes.
 *
 * `EventSource` is deliberately not used: it can't set custom query params
 * on reconnect, and this server doesn't read `Last-Event-ID` at all — the
 * resume contract is `sinceConversationSeq`/`sinceRunSeq` query params,
 * tracked from each event's own `seq` field, not from the SSE `id:` line
 * (which carries no scope tag — a client would have to inspect `data.runId`
 * anyway, so reading `seq` off the parsed envelope skips that step).
 */

import type { ClientEvent } from '@rharvey/whorl-client'
import {
  NoSuchRunError,
  RunNotRunningError,
  ConversationDeletedError,
  StaleHeadConflict,
  WhorlHttpError,
  type CancelAccepted,
  type RunStateResponse,
  type SendMessageAccepted,
  type ToolResultAccepted,
} from './types.js'

const RECONNECT_DELAY_MS = 250

/**
 * How many recent event ids to remember for duplicate filtering. The seq
 * cursors already stop the server replaying old durable events, so dedup only
 * has to absorb the small overlap around a reconnect — remembering every id
 * forever would just grow without bound on a long-lived page.
 */
const SEEN_ID_LIMIT = 1024

export interface SubscribeHandlers {
  /** Fires before every physical connection attempt, first one included. */
  onConnecting(): void
  /** Fires once per physical connection, once catch-up is complete. */
  onCaughtUp(): void
  onEvent(event: ClientEvent): void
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
  }): Promise<SendMessageAccepted>
  answerToolCall(
    runId: string,
    params: {
      readonly toolCallId: string
      readonly result: { readonly content: string; readonly isError?: boolean }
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

/** Only the fields this file needs to trust before handing an event to a caller. */
function isClientEventShaped(value: unknown): value is ClientEvent {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['type'] === 'string' &&
    (value['durability'] === 'durable' || value['durability'] === 'transient') &&
    typeof value['conversationId'] === 'string'
  )
}

/**
 * Headers sent on every request, the event stream included. This is where a
 * page puts the credential the server's identity resolver reads, such as
 * `{ authorization: 'Bearer ...' }`. A function is called again before every
 * request and every stream reconnect, so a refreshed token is picked up
 * without building a new client.
 */
export type RequestHeaders =
  | Readonly<Record<string, string>>
  | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>)

export interface TransportOptions {
  readonly baseUrl: string
  readonly conversationId: string
  readonly headers?: RequestHeaders
}

export function createTransport(options: TransportOptions): Transport {
  const baseUrl = options.baseUrl.replace(/\/$/, '')

  async function requestHeaders(extra: Record<string, string> = {}): Promise<Headers> {
    const supplied = options.headers
    const base = typeof supplied === 'function' ? await supplied() : supplied
    const headers = new Headers(base)
    for (const [name, value] of Object.entries(extra)) headers.set(name, value)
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

  return {
    async sendMessage(params) {
      const { status, body } = await post(`/conversations/${options.conversationId}/messages`, {
        text: params.text,
        expectedHeadNodeId: params.expectedHeadNodeId,
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as SendMessageAccepted
      if (status === 409 && isRecord(body)) {
        const actualHead = body['actualHead']
        throw new StaleHeadConflict(typeof actualHead === 'string' ? actualHead : null)
      }
      if (status === 410) throw new ConversationDeletedError(options.conversationId)
      throw new WhorlHttpError(status, body, `sendMessage failed with ${status}`)
    },

    async answerToolCall(runId, params) {
      const { status, body } = await post(`/runs/${runId}/tool-result`, {
        conversationId: options.conversationId,
        toolCallId: params.toolCallId,
        result: params.result,
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as ToolResultAccepted
      throw new WhorlHttpError(status, body, `answerToolCall failed with ${status}`)
    },

    async cancelRun(runId) {
      const { status, body } = await post(`/runs/${runId}/cancel`, undefined)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 202 body
      if (status === 202) return body as CancelAccepted
      if (status === 404 && errorBody(body) === 'not-running') throw new RunNotRunningError(runId)
      throw new WhorlHttpError(status, body, `cancelRun failed with ${status}`)
    },

    async getRunState(runId) {
      const { status, body } = await get(
        `/runs/${runId}?conversationId=${encodeURIComponent(options.conversationId)}`,
      )
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 200 body
      if (status === 200) return body as RunStateResponse
      if (status === 404 && errorBody(body) === 'no-such-run') throw new NoSuchRunError(runId)
      throw new WhorlHttpError(status, body, `getRunState failed with ${status}`)
    },

    subscribe(handlers) {
      // Separate from `currentAbort` below: this one governs the whole
      // subscription's lifetime, `currentAbort` just the physical connection
      // in flight — `setRunId` aborts only the latter, to force a reconnect
      // without ending the subscription.
      const lifecycle = new AbortController()
      let watchedRunId: string | undefined
      let sinceConversationSeq = 0
      let sinceRunSeq = 0
      const seen = new Set<string>()
      let currentAbort: AbortController | undefined
      // Set right before `setRunId` aborts the current connection, so the
      // reconnect loop can skip its backoff for a caller-requested switch —
      // only a connection that ended on its own (drop, error) should wait.
      let reconnectImmediately = false

      function handleFrame(raw: string): void {
        let eventName = 'message'
        const dataLines: string[] = []
        for (const line of raw.split('\n')) {
          if (line.startsWith('event: ')) eventName = line.slice('event: '.length)
          else if (line.startsWith('data: ')) dataLines.push(line.slice('data: '.length))
        }
        if (dataLines.length === 0) return
        let data: unknown
        try {
          data = JSON.parse(dataLines.join('\n'))
        } catch {
          return
        }
        if (eventName === 'caught-up') {
          handlers.onCaughtUp()
          return
        }
        if (!isClientEventShaped(data)) return
        if (seen.has(data.id)) return
        seen.add(data.id)
        if (seen.size > SEEN_ID_LIMIT) {
          // A Set iterates in insertion order, so the first entry is the oldest.
          const oldest = seen.values().next().value
          if (oldest !== undefined) seen.delete(oldest)
        }
        if (data.seq !== undefined) {
          if (data.runId === undefined)
            sinceConversationSeq = Math.max(sinceConversationSeq, data.seq)
          else if (data.runId === watchedRunId) sinceRunSeq = Math.max(sinceRunSeq, data.seq)
        }
        handlers.onEvent(data)
      }

      async function connectOnce(): Promise<void> {
        const controller = new AbortController()
        currentAbort = controller
        handlers.onConnecting()

        const params = new URLSearchParams()
        if (watchedRunId !== undefined) params.set('runId', watchedRunId)
        if (sinceConversationSeq > 0) {
          params.set('sinceConversationSeq', String(sinceConversationSeq))
        }
        if (watchedRunId !== undefined && sinceRunSeq > 0) {
          params.set('sinceRunSeq', String(sinceRunSeq))
        }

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
        if (!res.ok) {
          const failed = new WhorlHttpError(
            res.status,
            await parseJsonBody(res),
            `stream failed with ${res.status}`,
          )
          if (!controller.signal.aborted) handlers.onError?.(failed)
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
          if (runId === watchedRunId) return
          watchedRunId = runId
          sinceRunSeq = 0
          reconnectImmediately = true
          currentAbort?.abort()
        },
      }
    },
  }
}
