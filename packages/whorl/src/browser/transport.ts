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

import type {
  ClientEvent,
  ConversationListPage,
  MessageFile,
  SkillListItem,
  UploadedFile,
} from '../client/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/protocol.js'
import { ACCESS_DENIED, UNSUPPORTED_PROTOCOL } from '../client/protocol.js'
import {
  AccessDeniedError,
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
  /**
   * Fires before every physical connection attempt, first one included, with
   * the run that connection watches.
   */
  onConnecting(watchedRunId: string | undefined): void
  /** Fires once per physical connection, once catch-up is complete. */
  onCaughtUp(): void
  onEvent(event: ClientEvent): void
  /**
   * Fires for a failed connection. An `UnsupportedProtocolError` or an
   * `AccessDeniedError` is the last call: the subscription stops reconnecting
   * after it.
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
    readonly skills?: readonly string[]
  }): Promise<SendMessageAccepted>
  listSkills(): Promise<readonly SkillListItem[]>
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
  if (status === 403 && errorBody(body) === ACCESS_DENIED) return new AccessDeniedError()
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

/** The caller's headers, then `extra`, then the protocol version. */
async function buildHeaders(
  supplied: RequestHeaders | undefined,
  extra: Record<string, string> = {},
): Promise<Headers> {
  const base = typeof supplied === 'function' ? await supplied() : supplied
  const headers = new Headers(base)
  for (const [name, value] of Object.entries(extra)) headers.set(name, value)
  // Set last, so a supplied header of the same name cannot claim a version
  // this code does not speak.
  headers.set(CLIENT_PROTOCOL_HEADER, String(CLIENT_PROTOCOL_VERSION))
  return headers
}

/**
 * Settings for {@link listConversations}: where the host is, and which page to
 * ask for.
 *
 * @stable
 */
export interface ListConversationsOptions {
  readonly baseUrl: string
  /** The same headers a conversation client sends, with the credential the host reads. */
  readonly headers?: RequestHeaders
  /** List only this agent's conversations, on a host that serves several. */
  readonly agent?: string
  /**
   * `exclude`, the default, leaves archived conversations out. `include` keeps
   * them, and `only` lists nothing else.
   */
  readonly archived?: 'exclude' | 'include' | 'only'
  /** The most rows to return, from 1 to 100. The host defaults to 20. */
  readonly limit?: number
  /** The `nextCursor` of the page before. Omit it for the first page. */
  readonly cursor?: string
  readonly signal?: AbortSignal
}

/**
 * Asks the host for a page of the signed-in user's conversations, most recently
 * active first.
 *
 * Keep asking with each page's `nextCursor` until a page has none. A page can
 * be short, or empty, and still have one. A conversation that takes a message
 * between two pages moves to the front, so ask again with no cursor to refresh
 * the list, and drop a row whose `conversationId` is already shown.
 *
 * @stable
 */
export async function listConversations(
  options: ListConversationsOptions,
): Promise<ConversationListPage> {
  const params = new URLSearchParams()
  if (options.agent !== undefined) params.set('agent', options.agent)
  if (options.archived !== undefined) params.set('archived', options.archived)
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  if (options.cursor !== undefined) params.set('cursor', options.cursor)
  const query = params.size === 0 ? '' : `?${params.toString()}`
  const res = await fetch(`${options.baseUrl.replace(/\/$/, '')}/conversations${query}`, {
    headers: await buildHeaders(options.headers),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  const body = await parseJsonBody(res)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 200 body
  if (res.status === 200) return body as ConversationListPage
  throw httpError(res.status, body, `listConversations failed with ${res.status}`)
}

export function createTransport(options: TransportOptions): Transport {
  const baseUrl = options.baseUrl.replace(/\/$/, '')

  const requestHeaders = (extra: Record<string, string> = {}): Promise<Headers> =>
    buildHeaders(options.headers, extra)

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
    async listSkills() {
      const query = options.agent === undefined ? '' : `?agent=${encodeURIComponent(options.agent)}`
      const { status, body } = await get(`${conversationPath}/skills${query}`)
      if (status === 200 && isRecord(body) && Array.isArray(body['skills'])) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- trusts the host's own wire contract for a 200 body
        return body['skills'] as readonly SkillListItem[]
      }
      if (status === 409 && errorBody(body) === 'other-agent' && isRecord(body)) {
        const agent = body['agent']
        throw new OtherAgentError(typeof agent === 'string' ? agent : null)
      }
      if (status === 410) throw new ConversationDeletedError(options.conversationId)
      throw httpError(status, body, `listSkills failed with ${status}`)
    },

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
        ...(params.skills === undefined || params.skills.length === 0
          ? {}
          : { skills: params.skills }),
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
      // The conversation says where a paused run's log is. A running one needs only its id.
      const { status, body } = await post(`/runs/${runId}/cancel`, {
        conversationId: options.conversationId,
      })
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
      // Governs the whole subscription's lifetime. Each physical connection has
      // a controller of its own.
      const lifecycle = new AbortController()
      // The resume positions and the duplicate filter, kept across every
      // physical connection this subscription makes.
      const resume = createResumeState()
      let current: AbortController | undefined
      // Connections that watch the wrong run now, each still read until the one
      // that takes over has caught up. Closing them first would lose every
      // transient event sent in between, and a run starts speaking at once.
      const outgoing = new Set<AbortController>()
      // Set while the loop waits on a connection. `setRunId` calls it, so the
      // loop opens the next connection at once, without the wait a connection
      // that ended on its own gets.
      let openNext: (() => void) | undefined

      function closeOutgoing(): void {
        for (const controller of outgoing) controller.abort()
        outgoing.clear()
      }

      function handleFrame(raw: string, from: AbortController): void {
        if (from.signal.aborted) return
        const outcome = resume.accept(raw)
        if (outcome.kind === 'caught-up') {
          // An outgoing connection may still be catching up on the old run.
          if (from !== current) return
          closeOutgoing()
          handlers.onCaughtUp()
        } else if (outcome.kind === 'event') {
          const { event } = outcome
          // What an outgoing connection reads from its run's log is about a run
          // nobody watches any more.
          if (from !== current && event.seq !== undefined && event.runId !== undefined) return
          handlers.onEvent(event)
        }
      }

      async function connectOnce(controller: AbortController): Promise<void> {
        const query = resume.query()
        handlers.onConnecting(query.runId)

        const params = new URLSearchParams()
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
          reportError(error, controller)
          return
        }
        // A refused stream, such as a 401 for an expired token, answers with a
        // JSON error and no events. It is reported and retried like a dropped
        // connection, so a header function that refreshes the token gets its
        // chance on the next attempt.
        //
        // A refusal of this client's protocol version, or of this caller's
        // access to the conversation, is the exception. Retrying four times a
        // second fixes neither, so the subscription stops for good.
        if (!res.ok) {
          const failed = httpError(
            res.status,
            await parseJsonBody(res),
            `stream failed with ${res.status}`,
          )
          reportError(failed, controller)
          if (failed instanceof UnsupportedProtocolError || failed instanceof AccessDeniedError) {
            lifecycle.abort()
            closeOutgoing()
          }
          return
        }
        const body = res.body
        if (body === null) {
          reportError(new Error('stream response had no body'), controller)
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
              handleFrame(buffer.slice(0, boundary), controller)
              buffer = buffer.slice(boundary + 2)
              boundary = buffer.indexOf('\n\n')
            }
          }
        } catch (error) {
          reportError(error, controller)
        }
      }

      /** An outgoing connection that fails has a successor already, so nobody hears of it. */
      function reportError(error: unknown, from: AbortController): void {
        if (from === current && !from.signal.aborted) handlers.onError?.(error)
      }

      async function loop(): Promise<void> {
        // `lifecycle.signal.aborted` flips from outside this loop, via
        // `unsubscribe()` — the linter can't see that, but the loop re-reads
        // it every iteration.
        // oxlint-disable-next-line eslint/no-unmodified-loop-condition
        while (!lifecycle.signal.aborted) {
          const controller = new AbortController()
          current = controller
          const switched = new Promise<'switched'>((resolve) => {
            openNext = () => resolve('switched')
          })
          // oxlint-disable-next-line eslint/no-await-in-loop -- sequential reconnect loop by design
          const why = await Promise.race([connectOnce(controller), switched])
          if (lifecycle.signal.aborted) return
          if (why === 'switched') continue
          // Nothing took over from these, and the next attempt reads it all again.
          closeOutgoing()
          // oxlint-disable-next-line eslint/no-await-in-loop
          await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAY_MS))
        }
      }
      void loop()

      return {
        unsubscribe() {
          lifecycle.abort()
          current?.abort()
          closeOutgoing()
        },
        setRunId(runId) {
          if (!resume.watchRun(runId)) return
          if (current !== undefined) outgoing.add(current)
          current = undefined
          openNext?.()
        },
      }
    },
  }
}
