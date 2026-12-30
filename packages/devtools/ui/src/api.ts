/**
 * Typed fetch wrappers over `packages/devtools`'s HTTP routes, one per route
 * in `server.ts`. Same-origin in production (the built UI is served by the
 * devtools server itself); proxied by `vite.config.ts` in dev.
 *
 * Only element types come from `@rharvey/whorl-devtools` via `import type`
 * (erased, no runtime code enters the bundle) — the server's envelope
 * shapes (`{tenants}`, `{conversations}`, ...) aren't exported from the
 * library, so they're declared here instead.
 */

import type { ReplayResult, RunListing, RunTaint, TenantListing } from '../../dist/index.js'
import type {
  ArchiveOutcome,
  DeleteOutcome,
  ArchivedFilter,
  ConversationSearchResult,
  ConversationTimeline,
  ConversationTreeView,
  CostReport,
  HealthReport,
  RunSlots,
  RunVerification,
  StepRequest,
  StalledRunView,
  SuspendedCallView,
} from '../../dist/advanced.js'

export type ReaderLagEntry = HealthReport['readerLag'][number]
export type SuspensionWait = HealthReport['expiredSuspensions'][number]
export type FaultRecord = NonNullable<HealthReport['faults']>[number]
export type StepTaint = RunTaint['steps'][number]
export type { StalledRunView }

export class DevtoolsApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** A 501 means "this route needs a `host` the server wasn't given" — a distinct UI state, not a failure. */
export function isNotConfigured(error: unknown): boolean {
  return error instanceof DevtoolsApiError && error.status === 501
}

function hasErrorMessage(body: unknown): body is { error: string } {
  return (
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
  )
}

function errorMessageFrom(body: unknown): string {
  return hasErrorMessage(body) ? body.error : 'unknown error'
}

export function toApiError(status: number, body: unknown): DevtoolsApiError {
  return new DevtoolsApiError(status, errorMessageFrom(body))
}

function withQuery(path: string, query: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value)
  }
  const suffix = params.toString()
  return suffix.length > 0 ? `${path}?${suffix}` : path
}

async function getJson<T>(
  path: string,
  query: Record<string, string | undefined> = {},
): Promise<T> {
  const res = await fetch(withQuery(path, query))
  const body: unknown = await res.json().catch(() => undefined)
  if (!res.ok) throw toApiError(res.status, body)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the caller states the shape it expects from this route
  return body as T
}

async function postJson<T>(
  path: string,
  body: unknown,
  query: Record<string, string | undefined> = {},
): Promise<T> {
  const res = await fetch(withQuery(path, query), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const responseBody: unknown = await res.json().catch(() => undefined)
  if (!res.ok) throw toApiError(res.status, responseBody)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the caller states the shape it expects from this route
  return responseBody as T
}

export interface Scope {
  readonly tenant?: string
  readonly conversationId: string
}

export function fetchTenants(): Promise<{ readonly tenants: readonly TenantListing[] }> {
  return getJson('/tenants')
}

/** The filters `GET /conversations` takes. */
export interface ConversationFilters {
  /** Archived conversations are left out unless this says `include` or `only`. */
  readonly archived?: ArchivedFilter | undefined
  readonly principal?: string | undefined
  /** Only conversations that belong to this agent. */
  readonly agent?: string | undefined
  /** Text to look for in the id and the messages, ignoring case. */
  readonly q?: string | undefined
  /** Only conversations active at or after this time, in epoch milliseconds. */
  readonly since?: number | undefined
  readonly limit?: number | undefined
}

export function fetchConversations(
  tenant: string | undefined,
  filters: ConversationFilters = {},
): Promise<ConversationSearchResult> {
  return getJson('/conversations', {
    tenant,
    archived: filters.archived,
    principal: filters.principal,
    agent: filters.agent,
    q: filters.q,
    since: filters.since === undefined ? undefined : String(filters.since),
    limit: filters.limit === undefined ? undefined : String(filters.limit),
  })
}

/**
 * Archives the conversation, or with `archived: false` unarchives it. Asking
 * for the state it is already in answers `changed: false` and writes nothing.
 */
export function setConversationArchived(
  scope: Scope,
  archived: boolean,
  principal: string,
): Promise<ArchiveOutcome> {
  const verb = archived ? 'archive' : 'unarchive'
  return postJson(
    `/conversations/${encodeURIComponent(scope.conversationId)}/${verb}`,
    { principal },
    { tenant: scope.tenant },
  )
}

/** A skill a person may call with a message. */
export interface SkillChoice {
  readonly name: string
  readonly description: string
  /** What to type after the name, such as `[issue number]`. */
  readonly argumentHint?: string
}

/** What this server lets the screen do: send and archive (`write`), and delete. */
export interface Capabilities {
  readonly write: boolean
  readonly delete: boolean
  /** The agents the server runs. One agent may have no name. */
  readonly agents?: readonly {
    readonly name?: string
    readonly model: string
    /** The skills a person may call. Absent when there are none. */
    readonly skills?: readonly SkillChoice[]
  }[]
  /** The agent a new conversation gets when nobody picks one. */
  readonly defaultAgent?: string
}

export function fetchCapabilities(): Promise<Capabilities> {
  return getJson('/capabilities')
}

/**
 * Deletes the conversation for good: marks it, then erases it once the
 * server's readers have read past the mark. `destroyed: false` means it is
 * marked and hidden, and asking again finishes it.
 */
export function deleteConversation(
  scope: Scope,
  principal: string,
): Promise<DeleteOutcome & { readonly ok: true }> {
  return postJson(
    `/conversations/${encodeURIComponent(scope.conversationId)}/delete`,
    { principal },
    { tenant: scope.tenant },
  )
}

export function fetchConversationTree(scope: Scope): Promise<ConversationTreeView> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}`, {
    tenant: scope.tenant,
  })
}

export function fetchConversationTimeline(scope: Scope): Promise<ConversationTimeline> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/events`, {
    tenant: scope.tenant,
  })
}

/** How often to ask again when the server will not push. */
const TAIL_INTERVAL_MS = 1000

/** How long to wait before dialling a dropped stream again. */
const RECONNECT_DELAY_MS = 250

export interface TimelineHandlers {
  /** The whole timeline as the server now has it. The caller folds it in. */
  readonly onTimeline: (timeline: ConversationTimeline) => void
  /** Something went wrong on one pass. The tail keeps going regardless. */
  readonly onError?: (error: unknown) => void
}

export interface TimelineSubscription {
  close(): void
}

function streamPath(scope: Scope): string {
  return withQuery(`/conversations/${encodeURIComponent(scope.conversationId)}/stream`, {
    tenant: scope.tenant,
  })
}

/**
 * Watches a conversation and hands over what the server has, until closed.
 *
 * This is the one place the rest of the UI talks to about live events, and the
 * whole timeline is what it hands over every time — the same thing the first
 * load asked for. Folding that into what is already on screen is the caller's
 * job, and costs nothing when nothing changed.
 *
 * The server pushes a line down an open connection whenever the conversation
 * grows, which is the cue to ask again. A server that will not hold a
 * connection open is asked on a timer instead, forever: that is a server
 * without the route, not a server having a bad moment.
 *
 * One request is in flight at a time, on either path — a slow answer delays
 * the next look rather than stacking up behind it.
 */
export function subscribeTimeline(scope: Scope, handlers: TimelineHandlers): TimelineSubscription {
  let closed = false
  const stopped = new AbortController()
  let asking: TimelineSubscription | undefined

  let looking = false
  let lookAgain = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const look = (): void => {
    if (closed) return
    if (looking) {
      lookAgain = true
      return
    }
    looking = true
    void (async () => {
      let failed = false
      try {
        const timeline = await fetchConversationTimeline(scope)
        if (!closed) handlers.onTimeline(timeline)
      } catch (error) {
        failed = true
        if (!closed) handlers.onError?.(error)
      }
      looking = false
      if (closed) return
      if (lookAgain) {
        lookAgain = false
        look()
        return
      }
      // A look that failed has to try itself again. The cue that prompted it
      // has been and gone, and nothing promises another: a conversation whose
      // run has finished may never grow again, and the screen would sit there
      // quietly out of date with nothing to say it.
      if (failed) retry = setTimeout(look, TAIL_INTERVAL_MS)
    })()
  }

  // True once a connection has been answered. It is what tells a server that
  // cannot push apart from a server that just went away for a moment.
  let reached = false

  async function readStream(): Promise<void> {
    const res = await fetch(streamPath(scope), { signal: stopped.signal })
    if (!res.ok) throw toApiError(res.status, await res.json().catch(() => undefined))
    const body = res.body
    if (body === null) throw new Error('the event stream carried no body')
    reached = true

    const reader = body.getReader()
    const decoder = new TextDecoder()
    let held = ''
    for (;;) {
      // Reading one live stream, one chunk at a time.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { value, done } = await reader.read()
      if (done) return
      held += decoder.decode(value, { stream: true })
      let end = held.indexOf('\n\n')
      while (end !== -1) {
        // Every frame this route sends means the same thing, so there is
        // nothing in one to read beyond its name.
        if (held.slice(0, end).includes('event: changed')) look()
        held = held.slice(end + 2)
        end = held.indexOf('\n\n')
      }
    }
  }

  async function watch(): Promise<void> {
    // `closed` flips from `close()` below, which the linter cannot see.
    // oxlint-disable-next-line eslint/no-unmodified-loop-condition
    while (!closed) {
      try {
        // The connection lasts as long as the screen does; this is the loop
        // that dials it again, not one that spins.
        // oxlint-disable-next-line eslint/no-await-in-loop
        await readStream()
      } catch (error) {
        if (closed) return
        if (!reached) {
          // Never answered once, so there is nothing here to reconnect to.
          asking = pollTimeline(scope, handlers)
          return
        }
        // Answered before and gone now — a restarted dev server, most likely.
        handlers.onError?.(error)
      }
      if (closed) return
      // oxlint-disable-next-line eslint/no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAY_MS))
    }
  }
  void watch()

  return {
    close(): void {
      closed = true
      stopped.abort()
      if (retry !== undefined) clearTimeout(retry)
      asking?.close()
    },
  }
}

/** The fallback: ask on a timer, one request at a time, until closed. */
function pollTimeline(scope: Scope, handlers: TimelineHandlers): TimelineSubscription {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const look = async (): Promise<void> => {
    try {
      const timeline = await fetchConversationTimeline(scope)
      if (!closed) handlers.onTimeline(timeline)
    } catch (error) {
      if (!closed) handlers.onError?.(error)
    }
    if (!closed) timer = setTimeout(() => void look(), TAIL_INTERVAL_MS)
  }

  timer = setTimeout(() => void look(), TAIL_INTERVAL_MS)

  return {
    close(): void {
      closed = true
      if (timer !== undefined) clearTimeout(timer)
    },
  }
}

export interface SendMessageRequest {
  readonly principal: string
  readonly text: string
  /**
   * The message this one follows. `null` is the positive claim that the
   * conversation is empty, not "I did not look" — the server refuses a send
   * that names a head which has since moved, so two windows cannot both append
   * to the same place.
   */
  readonly expectedHeadNodeId: string | null
  /**
   * Present for a reply from an earlier node: cuts a branch at `fromNodeId`
   * instead of appending under the head. `expectedHeadNodeId` still guards the
   * live head — the same stale-head check every send makes — `fromNodeId` is
   * only where the new branch grows from.
   */
  readonly fork?: { readonly fromNodeId: string; readonly reason: 'fork' }
  /** The agent to answer, on a conversation's first message. It stays that conversation's agent. */
  readonly agent?: string
  /** Files uploaded with `uploadFile`, sent as parts of the message after its text. */
  readonly files?: readonly MessageFile[]
  /** The name of the skill this message calls, which makes `text` its arguments. */
  readonly skill?: string
}

/** A file a message carries, as `uploadFile` answered it. */
export interface MessageFile {
  readonly uri: string
  readonly mediaType: string
  readonly name?: string
}

/** What the server says about a file it stored. */
export interface UploadedFile extends MessageFile {
  readonly bytes: number
  readonly hash: string
}

/**
 * Stores a file in the conversation and answers where it is. The file is in
 * no message until a `sendMessage` names it in `files`.
 */
export async function uploadFile(scope: Scope, file: File): Promise<UploadedFile> {
  const path = withQuery(`/conversations/${encodeURIComponent(scope.conversationId)}/blobs`, {
    tenant: scope.tenant,
    name: file.name === '' ? undefined : file.name,
  })
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': file.type === '' ? 'application/octet-stream' : file.type },
    body: file,
  })
  const body: unknown = await res.json().catch(() => undefined)
  if (res.status === 415) {
    const type = file.type === '' ? 'this kind of file' : file.type
    throw new DevtoolsApiError(415, `${type} can't be sent to the model`)
  }
  if (!res.ok) throw toApiError(res.status, body)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the upload route answers an UploadedFile
  return body as UploadedFile
}

/** Where the browser fetches a file a message in the conversation carries. */
export function blobUrl(scope: Scope, uri: string): string {
  return withQuery(`/conversations/${encodeURIComponent(scope.conversationId)}/blobs`, {
    tenant: scope.tenant,
    uri,
  })
}

export interface SendMessageResult {
  readonly runId: string
  readonly head: string
  readonly seq: number
}

/**
 * Says something to the conversation and starts a run. Answers as soon as the
 * message is on disk, before the run has done anything — what the run does
 * next arrives through `subscribeTimeline`.
 */
export function sendMessage(scope: Scope, request: SendMessageRequest): Promise<SendMessageResult> {
  return postJson(`/conversations/${encodeURIComponent(scope.conversationId)}/messages`, request, {
    tenant: scope.tenant,
  })
}

export function fetchConversationRuns(
  scope: Scope,
): Promise<{ readonly runs: readonly RunListing[] }> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/runs`, {
    tenant: scope.tenant,
  })
}

export function fetchConversationCost(scope: Scope): Promise<CostReport> {
  return getJson(`/conversations/${encodeURIComponent(scope.conversationId)}/cost`, {
    tenant: scope.tenant,
  })
}

export function fetchHealth(scope: Scope): Promise<HealthReport> {
  return getJson('/health', { conversation: scope.conversationId, tenant: scope.tenant })
}

export function fetchRunCost(scope: Scope, runId: string): Promise<CostReport> {
  return getJson(`/runs/${encodeURIComponent(runId)}/cost`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export function fetchRunVerify(scope: Scope, runId: string): Promise<RunVerification> {
  return getJson(`/runs/${encodeURIComponent(runId)}/verify`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

/** One step's request, rebuilt from the record and checked against its hash. */
export function fetchStepRequest(
  scope: Scope,
  runId: string,
  stepIndex: number,
): Promise<StepRequest> {
  return getJson(`/runs/${encodeURIComponent(runId)}/steps/${stepIndex}/request`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

/** What each step showed the model beside the messages: every slot's members and their text. */
export function fetchRunSlots(scope: Scope, runId: string): Promise<RunSlots> {
  return getJson(`/runs/${encodeURIComponent(runId)}/slots`, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

/** What a run is waiting on right now, or `undefined` if it is not suspended. */
export async function fetchSuspendedCall(
  scope: Scope,
  runId: string,
): Promise<SuspendedCallView | undefined> {
  const answer = await getJson<{ readonly call: SuspendedCallView | null }>(
    `/runs/${encodeURIComponent(runId)}/suspended`,
    { conversation: scope.conversationId, tenant: scope.tenant },
  )
  return answer.call ?? undefined
}

/** What a resume brings: a client-side tool's result, or a decision on a call waiting for approval. */
export type ResumeAnswer =
  | { readonly result: { readonly content: string; readonly isError?: boolean } }
  | { readonly decision: { readonly approved: boolean; readonly reason?: string } }

export type ResumeRunRequest = {
  readonly principal: string
  readonly toolCallId: string
} & ResumeAnswer

/** How a resumed run ended, as `resumeTurn` reports it. */
export interface ResumeRunOutcome {
  readonly status: 'completed' | 'failed' | 'suspended'
  readonly code?: string
  readonly message?: string
}

/**
 * Submits the answer to a suspended call: the client's result, or a person's decision. The server validates it
 * against the log — a stale `toolCallId`, an expired suspension — and answers
 * with a typed outcome rather than an HTTP error, so a refusal reads the same
 * way `resumeTurn` itself reports one.
 */
export function resumeRun(
  scope: Scope,
  runId: string,
  request: ResumeRunRequest,
): Promise<ResumeRunOutcome> {
  return postJson(`/runs/${encodeURIComponent(runId)}/resume`, request, {
    conversation: scope.conversationId,
    tenant: scope.tenant,
  })
}

export interface RunAddressInput {
  readonly tenantId: string
  readonly conversationId: string
  readonly runId: string
}

export interface ReplayRequest {
  readonly source: RunAddressInput
  readonly into: { readonly conversationId: string }
  readonly principal: string
  readonly prompt?: { readonly text: string; readonly version?: string }
}

export function postReplay(request: ReplayRequest): Promise<ReplayResult> {
  return postJson('/replay', request)
}

export interface CompareRequest {
  readonly replay: RunAddressInput
  readonly source: RunAddressInput
}

export function postCompare(request: CompareRequest): Promise<RunTaint> {
  return postJson('/compare', request)
}
