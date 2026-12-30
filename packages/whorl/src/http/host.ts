/**
 * The HTTP host: the routes over the conversation commands and
 * `runTurn`/`resumeTurn`, redacted through `packages/client` on the way out.
 *
 * The host never takes a tenant or a principal from the request body or
 * query string. Every route asks the `identity` resolver the host author
 * supplied, and every read and write it then does is keyed by the tenant the
 * resolver returned. A conversation or run id names something inside that
 * tenant only, so tenant A asking for tenant B's conversation id reaches an
 * empty conversation of A's own and never B's.
 *
 * Two routes don't wait for the run they start (`POST .../messages`,
 * `POST .../tool-result`): they respond as soon as the one write they're
 * responsible for is durable, and let the stream endpoint carry the rest.
 * That's deliberate — a turn can take a while, and there is no reason to hold
 * an HTTP request open for it when SSE already exists for exactly this.
 *
 * With a `canAccess` check set, every route that touches a conversation asks it
 * first. The routes that name the conversation in their path are checked in one
 * place, before their handler runs. The run routes learn the conversation from
 * the body, the query string or the live run, and check it there.
 *
 * Three routes start no run at all (`POST .../branches`, `POST .../path`,
 * `POST .../deletion`). Each is one command against the conversation, and that
 * command's write is on disk before the route answers, so there is nothing
 * left in flight for the caller to wait on.
 *
 * Every request names the client protocol version it speaks in a
 * `Whorl-Protocol` header. A request naming a version this host cannot serve,
 * or none, gets a 406 listing the versions it can, before the identity
 * resolver or the route runs. Every answer carries the header back, and the
 * stream repeats the version in its `caught-up` frame.
 *
 * The routes are written once, against the Web `Request` and `Response`. The
 * host hands them out as a `fetch` handler, and `node.ts` wraps the same
 * handler as a Node `RequestListener`.
 */

import type { RequestListener } from 'node:http'
import type { ClientEvent } from '../client/index.js'
import type { CaughtUpData, UnsupportedProtocolBody } from '../client/protocol.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION, toClientEvent } from '../client/index.js'
import {
  ACCESS_DENIED,
  parseProtocolVersion,
  UNKNOWN_SKILL,
  UNSUPPORTED_PROTOCOL,
  type ConversationListPage,
  type SkillList,
} from '../client/protocol.js'
import {
  currentPath,
  pathTo,
  type ApplyResult,
  type BranchReason,
  type CalledSkill,
  type CommandContext,
  type ConversationWriter,
  type DeletionReason,
  type MessageNode,
  type SecretHashKey,
} from '../conversation/index.js'
import { isAgentName } from '../conversation/agents.js'
import { CONVERSATION_AGENT_BOUND } from '../conversation/events.js'
import { decodeEvent } from '../events/codec.js'
import {
  conversationStart,
  listConversationSummaries,
  type ConversationSummary,
} from '../conversation/summaries.js'
import {
  conversationId,
  nodeId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  ulid,
  type ContentPart,
  type ConversationId,
  type DurableEvent,
  type NodeId,
  type PrincipalId,
  type RunId,
  type TenantId,
  type WhorlEvent,
} from '../events/index.js'
import {
  LocalLogNotifier,
  StaleEpochError,
  StreamDestroyedError,
  StreamHub,
  type ConversationScope,
  type LogNotifier,
  type Projection,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import {
  inlineText,
  readStream,
  reconcile,
  resumeTurn,
  runTurn,
  UnknownSkillError,
  type AgentRunConfig,
  type ToolCallDecision,
  type TurnResult,
} from '../run/index.js'
import { cancelPausedRun } from '../run/cancel.js'
import { type ToolResult } from '../tools/index.js'
import { NO_TOOLS } from '../tools/execute.js'
import { projectContent } from '../client/content.js'
import { storeFile } from '../run/media.js'
import {
  bareMediaType,
  checkFileName,
  messageFileParts,
  readMessageFiles,
  uploadPolicy,
  type UploadOptions,
} from './uploads.js'
import type { UploadedFile } from '../client/protocol.js'
import type { ConversationAccessCheck, ConversationAction } from './access.js'
import { ConversationPool, type ConversationLease } from './conversation-pool.js'
import {
  IdentityRejectedError,
  type IdentityRequest,
  type IdentityResolver,
  type ResolvedIdentity,
} from './identity.js'
import { toRequestListener } from './node.js'
import { FollowedConversations } from './projections.js'
import { RunBus, type DeltaBus } from './run-bus.js'
import { formatSseFrame, SSE_HEADERS, type SseFrame } from './sse.js'
import { tailStream } from './tail.js'
import { traceFromHeaders } from './trace.js'

/**
 * The cross-origin (CORS) headers sent to a caller the host lets in. Which
 * origin they name, and whether they allow credentials, depends on
 * `allowedOrigins` and is added per request by {@link corsHeaders}.
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  // `traceparent` is listed so a browser's preflight lets it through. Without
  // it a cross-origin caller cannot hand this host a trace to join.
  // `Authorization` is listed so a browser can send the bearer token the
  // identity resolver reads. `Whorl-Protocol` is listed because every request
  // has to name the protocol version it speaks.
  'Access-Control-Allow-Headers': `Content-Type, Authorization, traceparent, ${CLIENT_PROTOCOL_HEADER}`,
  // A browser hides response headers from a cross-origin page unless they are
  // listed here, and a client reads the version the host answered with.
  'Access-Control-Expose-Headers': CLIENT_PROTOCOL_HEADER,
} as const

/** Which pages a host lets in, settled once from `allowedOrigins`. */
type CorsPolicy =
  | { readonly kind: 'same-origin' }
  | { readonly kind: 'any' }
  | { readonly kind: 'listed'; readonly origins: ReadonlySet<string> }

/** Checks `allowedOrigins` once, at startup, so a typo fails before the first request. */
function corsPolicy(allowed: HttpHostSharedOptions['allowedOrigins']): CorsPolicy {
  if (allowed === undefined) return { kind: 'same-origin' }
  if (allowed === '*') return { kind: 'any' }
  if (allowed.length === 0) return { kind: 'same-origin' }
  return { kind: 'listed', origins: new Set(allowed.map(toOrigin)) }
}

/**
 * Turns an entry such as `https://App.example.com/` into the form a browser
 * sends in its `Origin` header, `https://app.example.com`, and refuses
 * anything that is not an origin.
 */
function toOrigin(entry: string): string {
  const refuse = (): TypeError =>
    new TypeError(
      `allowedOrigins entry "${entry}" is not an origin such as https://app.example.com`,
    )
  if (!URL.canParse(entry)) throw refuse()
  const url = new URL(entry)
  // A scheme such as `file:` has no origin a browser would send, and a path,
  // query or user name means the entry names something narrower than an origin.
  const extra = url.pathname !== '/' || url.search !== '' || url.hash !== ''
  if (url.origin === 'null' || extra || url.username !== '' || url.password !== '') {
    throw refuse()
  }
  return url.origin
}

/**
 * The cross-origin headers for one answer. A listed origin is named back with
 * credentials allowed. `Vary: Origin` tells a cache that the answer depends on
 * the caller, so it never hands one origin's answer to another.
 */
function corsHeaders(policy: CorsPolicy, origin: string | null): Record<string, string> {
  if (policy.kind === 'same-origin') return {}
  if (policy.kind === 'any') return { ...CORS_HEADERS, 'Access-Control-Allow-Origin': '*' }
  if (origin === null || !policy.origins.has(origin)) return { Vary: 'Origin' }
  return {
    ...CORS_HEADERS,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    Vary: 'Origin',
  }
}

/**
 * The protocol versions this host can serve. A request naming any other
 * version, or none, gets a 406 before its route runs.
 */
const SUPPORTED_PROTOCOLS: readonly number[] = [CLIENT_PROTOCOL_VERSION]

/**
 * Sent on every answer. With one version supported, the version served is
 * always that one, and a 406 names it too, as the version this host speaks.
 */
const RESPONSE_HEADERS = {
  [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
} as const

/**
 * What a host reads its log through, handed to its `projections` so they read
 * through the same hub and wake as soon as a run writes.
 *
 * @stable
 */
export interface HttpHostLog {
  readonly driver: StorageDriver
  readonly hub: StreamHub
}

/**
 * What every host takes, however many agents it serves.
 *
 * @stable
 */
export interface HttpHostSharedOptions {
  /** The storage driver that holds the log every route reads and writes. */
  readonly driver: StorageDriver
  /**
   * Decides which tenant and principal each request acts as. Required, so a
   * host cannot go live without someone choosing how callers prove who they
   * are. `insecureLocalDevIdentity()` is the choice for a laptop and nowhere
   * else.
   */
  readonly identity: IdentityResolver
  /**
   * Decides who may read, write or delete each conversation inside a tenant.
   * The host asks it on every request for a conversation, and for every row of
   * the conversation list.
   *
   * **Left out, every user in a tenant can read, write and delete every
   * conversation in it**, given its id. That is right only when each tenant is
   * one person, or a group that shares everything. Pass `startedByCaller` to
   * keep each conversation to the person who started it, or your own check to
   * share them by your app's rules.
   */
  readonly canAccess?: ConversationAccessCheck
  /**
   * Whose conversations `GET /conversations` lists. `own`, the default, lists
   * the ones the caller has sent a message in. `tenant` lists every
   * conversation in the tenant. Either way, `canAccess` then drops each one the
   * caller may not read, so with no `canAccess`, `tenant` shows every user's
   * conversations to every other user.
   */
  readonly conversationList?: 'own' | 'tenant'
  /**
   * A path prefix the routes sit under, such as `/whorl`. A request
   * outside it answers 404. Leave it unset when the server in front already
   * strips its own prefix before handing the request over.
   */
  readonly basePath?: string
  /**
   * The key for the keyed hashes Whorl keeps in place of content tagged
   * `secret`. Load it from a secret store, keep it apart from the database,
   * and keep it for as long as the database: without it, nobody can check
   * those hashes.
   */
  readonly secretHashKey: SecretHashKey
  /** The clock, in milliseconds since the epoch. Defaults to `Date.now`; tests pass a fixed one. */
  readonly now?: () => number
  /**
   * Base backstop poll for the shared stream tails. Leave unset in real use —
   * the hub then paces itself, slow once writer pokes prove themselves. Tests
   * set it low to make a missed wake visible quickly.
   */
  readonly pollIntervalMs?: number
  /** Supplied to share one notifier across hosts, or to swap in a cross-process one. */
  readonly notifier?: LogNotifier
  /** Carries transient deltas to SSE connections. Defaults to in-process. */
  readonly bus?: DeltaBus
  /**
   * Starts every stream on the slow backstop poll at once, because the
   * deployment guarantees that every writer pokes the notifier. Leave it unset
   * unless that holds: a stream whose writer never pokes would then wait on
   * the slow poll.
   */
  readonly trustedWake?: boolean
  /**
   * How often to look for pooled conversation writers nothing is using. Unset
   * means never.
   *
   * A writer unused across two consecutive looks is closed, so one survives
   * between one and two intervals after its last use. Left open forever, a
   * writer holds a folded tree that grows with its conversation, a buffer, a
   * driver handle and an epoch — per conversation this process has ever touched.
   *
   * The cost lands on the next request for a closed conversation: reopening
   * bumps the epoch and folds the whole conversation again. So a short interval
   * turns a quiet-but-alive conversation into a full fold per message, and the
   * right number depends on how many conversations a deployment holds against
   * how long they sit between turns.
   *
   * The host's {@link projections} let go of a conversation when its writer is
   * closed, so unset also means they follow every conversation this process
   * has ever written.
   */
  readonly idleWriterSweepMs?: number
  /**
   * Builds the projections this host runs, such as metrics and audit. It is
   * called once, when the host is created, with the driver and the stream hub
   * the host reads through, which are what each projection's own config needs.
   *
   * The host tells each one to follow a conversation when it opens a writer on
   * it, and to let go once `idleWriterSweepMs` closes that writer. `close`
   * stops them, after they have read what the runs still going at that moment
   * wrote. So a host never calls `followConversation`, `unfollowConversation`
   * or `stop` on them itself.
   *
   * A projection that fails costs no request. It reports the failure to the
   * `onError` in its own config.
   */
  readonly projections?: (log: HttpHostLog) => readonly Projection[]
  /**
   * The largest request body, in bytes, a route will read. A larger body
   * answers 413 and the host stops reading it. Defaults to 1 MiB
   * (`DEFAULT_MAX_BODY_BYTES`), far above what a message, a branch or a tool
   * result needs, and small enough that one caller cannot hold much memory
   * with a single request.
   */
  readonly maxBodyBytes?: number
  /**
   * The web origins whose pages may call this host from a browser. Unset, or
   * an empty list, means only pages served from the host's own origin can: the
   * host sends no cross-origin (CORS) headers, so a browser refuses every
   * other page.
   *
   * A list names exact origins, such as `https://app.example.com`, with no
   * path. A request from a listed origin gets that origin back with
   * `Access-Control-Allow-Credentials: true`, so the browser sends its cookies.
   * A malformed entry, or one with a path, throws a `TypeError` when the host
   * is created.
   *
   * `'*'` lets a page on any origin call the host, and the browser then sends
   * no cookies. It suits a host whose callers prove who they are with a token
   * in a header. It does not suit a host that trusts where a request comes
   * from, such as one on localhost behind `insecureLocalDevIdentity()`,
   * because any website the user has open could call it.
   */
  readonly allowedOrigins?: '*' | readonly string[]
  /**
   * Which files a client may upload and send with a message: the largest
   * size, the media types, and how many one message may carry. Left out, a
   * host takes files up to 20 MiB of the types in
   * `DEFAULT_UPLOAD_MEDIA_TYPES`, at most 20 a message.
   */
  readonly uploads?: UploadOptions
}

/**
 * One agent a host serves: what each of its turns and resumes runs with. It is
 * the same {@link AgentRunConfig} every host takes, so a host spreads an
 * agent's run options in.
 *
 * @stable
 */
export interface HttpHostAgent extends AgentRunConfig {
  /**
   * The agent's name, as `agentRunOptions` sets it. In `agents` the key names
   * the agent, and a name here that differs from its key is refused at startup.
   */
  readonly agent?: string
}

/**
 * A host that serves one agent, given inline.
 *
 * With `agent` set, the host binds each new conversation to that name and
 * refuses a conversation bound to any other. With `agent` unset, it binds
 * nothing and serves only conversations that have no binding.
 *
 * @stable
 */
export interface SingleAgentHostOptions extends HttpHostSharedOptions, HttpHostAgent {
  /** Absent: a host with `agents` uses {@link MultiAgentHostOptions}. */
  readonly agents?: never
  /** Absent: only a host with several agents names a default. */
  readonly defaultAgent?: never
  /** Absent: only a host with several agents has one to choose. */
  readonly agentForNewConversation?: never
}

/**
 * A host that serves several named agents over one driver.
 *
 * Several agents belong in one host, never in two hosts over the same
 * database. Each host keeps its own writers, and a second writer on a
 * conversation takes over from the first, whose next write is rejected. So two
 * hosts sharing a conversation would keep turning each other's writes away.
 *
 * @stable
 */
export interface MultiAgentHostOptions extends HttpHostSharedOptions {
  /** Every agent this host serves, by name. */
  readonly agents: Readonly<Record<string, HttpHostAgent>>
  /**
   * The agent a new conversation gets when its first message names none and
   * `agentForNewConversation` does not choose one. It also serves every
   * conversation that has messages and no binding. It has to be a key of
   * `agents`.
   */
  readonly defaultAgent: string
  /**
   * Chooses the agent for a new conversation from who is calling, such as to
   * try an agent on a few accounts first. The host calls it when a first
   * message names no agent, with the identity the resolver returned. It
   * answers a key of `agents`, or `undefined` for `defaultAgent`.
   *
   * A message that names an agent keeps it, and a conversation that has started
   * keeps its agent, so a new answer moves nothing. The message can still be
   * refused after the call, so an answer does not mean a conversation was
   * started.
   *
   * An answer that is not a key of `agents` gets a 500 and saves nothing, and
   * so does a throw.
   */
  readonly agentForNewConversation?: (
    identity: ResolvedIdentity,
  ) => string | undefined | Promise<string | undefined>
}

/**
 * Settings for {@link createHttpHost}: one agent, or several served side by side.
 *
 * @stable
 */
export type HttpHostOptions = SingleAgentHostOptions | MultiAgentHostOptions

/**
 * The body cap a host gets when `maxBodyBytes` is unset: 1 MiB.
 *
 * @internal
 */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

/**
 * The same routes in two shapes, sharing one set of handlers, writers and
 * stream tails. Mount whichever one the server in front speaks.
 *
 * @stable
 */
export interface HttpHost {
  /**
   * The Web-standard handler, for servers that speak `Request` and `Response`
   * (Bun, Deno, Cloudflare Workers, Hono). It never rejects. Every failure
   * comes back as a JSON error response.
   */
  readonly fetch: (request: Request) => Promise<Response>
  /** The same routes for `node:http`, Express and anything else that takes a Node listener. */
  readonly requestListener: RequestListener
  close(): Promise<void>
}

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function expectRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new HttpError(400, 'expected a JSON object body')
  return value
}

function requireString(fields: Record<string, unknown>, field: string): string {
  const value = fields[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpError(400, `missing or invalid "${field}"`)
  }
  return value
}

/** The most rows a caller may ask the conversation list for at once. */
const MAX_LIST_LIMIT = 100
const DEFAULT_LIST_LIMIT = 20

const ARCHIVED_FILTERS = ['exclude', 'include', 'only'] as const

/** Reads a query parameter written in plain digits, from 1 to `max`. */
function readCount(params: URLSearchParams, name: string, max: number): number | undefined {
  const value = params.get(name)
  if (value === null) return undefined
  const parsed = /^[0-9]{1,16}$/.test(value) ? Number(value) : 0
  if (parsed < 1 || parsed > max) {
    throw new HttpError(400, `"${name}" is not a value this host takes`)
  }
  return parsed
}

/**
 * How often an open stream asks `canAccess` again, so a person whose access was
 * taken away stops receiving without the host ending every connection.
 */
const ACCESS_RECHECK_MS = 60_000

const BRANCH_REASONS: readonly BranchReason[] = ['edit', 'regenerate', 'retry', 'fork']
const DELETION_REASONS: readonly DeletionReason[] = ['user-request', 'retention', 'admin']

/**
 * Reads a field that has to be one of a fixed set of words.
 *
 * The word is copied into an event that is never rewritten, so an unknown one
 * is refused here rather than stored forever.
 */
function requireOneOf<T extends string>(
  fields: Record<string, unknown>,
  field: string,
  allowed: readonly T[],
): T {
  const value = requireString(fields, field)
  const match = allowed.find((option) => option === value)
  if (match === undefined) {
    throw new HttpError(400, `"${field}" must be one of: ${allowed.join(', ')}`)
  }
  return match
}

/**
 * `undefined` is a claim ("this conversation is empty"), not an omission —
 * see `AppendMessageCommand`'s `expectedHeadNodeId`. JSON has no `undefined`,
 * so the wire encoding is: `null` makes the claim, an absent key is a real
 * omission and a request error.
 */
function readExpectedHead(fields: Record<string, unknown>): NodeId | undefined {
  if (!('expectedHeadNodeId' in fields)) {
    throw new HttpError(400, '"expectedHeadNodeId" is required — null claims an empty conversation')
  }
  const value = fields['expectedHeadNodeId']
  if (value === null) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpError(400, '"expectedHeadNodeId" must be a string or null')
  }
  return nodeId(value)
}

/** The identity a resolver returned, checked and typed. Every route acts as exactly this. */
interface Caller {
  readonly tenantId: TenantId
  readonly principal: PrincipalId
  /** The resolver's value for the turns this request runs. */
  readonly hostContext?: unknown
}

/**
 * Asks the host's resolver who is calling.
 *
 * A refusal becomes the 401 or 403 the resolver chose. An id the log would
 * refuse, such as a principal with an `@` in it, becomes a 500, because the
 * caller sent nothing wrong. The resolver handed back an identity no record
 * may carry, and that is the host's bug to fix.
 */
async function resolveCaller(
  resolver: IdentityResolver,
  request: IdentityRequest,
): Promise<Caller> {
  let resolved: ResolvedIdentity
  try {
    resolved = await resolver(request)
  } catch (error) {
    if (error instanceof IdentityRejectedError) throw new HttpError(error.status, error.message)
    throw error
  }
  try {
    return {
      tenantId: tenantId(resolved.tenantId),
      principal: principalId(resolved.principal),
      ...(resolved.hostContext === undefined ? {} : { hostContext: resolved.hostContext }),
    }
  } catch (error) {
    throw new HttpError(
      500,
      `identity resolver returned an unusable identity: ${errorMessage(error)}`,
    )
  }
}

/** The result a client sent, as `content` and `isError` only. Any other field is ignored. */
function readToolResult(fields: Record<string, unknown>): ToolResult {
  const value = fields['result']
  if (!isRecord(value)) throw new HttpError(400, 'missing "result"')
  const content = value['content']
  if (typeof content !== 'string') throw new HttpError(400, '"result.content" must be a string')
  const isError = value['isError']
  if (isError !== undefined && typeof isError !== 'boolean') {
    throw new HttpError(400, '"result.isError" must be a boolean')
  }
  return isError === undefined ? { content } : { content, isError }
}

/**
 * The decision a client sent: `approved`, and an optional `reason`. Any other
 * field is ignored.
 */
function readDecision(fields: Record<string, unknown>): ToolCallDecision {
  const value = fields['decision']
  if (!isRecord(value)) throw new HttpError(400, 'missing "decision"')
  const approved = value['approved']
  if (typeof approved !== 'boolean') {
    throw new HttpError(400, '"decision.approved" must be a boolean')
  }
  const reason = value['reason']
  if (reason !== undefined && typeof reason !== 'string') {
    throw new HttpError(400, '"decision.reason" must be a string')
  }
  return reason === undefined ? { approved } : { approved, reason }
}

/**
 * Reads the whole body as text, refusing with 413 once it passes `limit`
 * bytes. A `Content-Length` over the limit is refused before any byte is read.
 * A body with no length, or one that lies about it, is counted as it arrives,
 * and the read stops at the first chunk that goes over.
 */
async function readBodyText(request: Request, limit: number): Promise<string> {
  const tooLarge = new HttpError(413, `request body is larger than ${limit} bytes`)
  const declared = Number(request.headers.get('content-length') ?? Number.NaN)
  if (declared > limit) {
    await request.body?.cancel()
    throw tooLarge
  }
  if (request.body === null) return ''

  const reader = request.body.getReader()
  // A decoder in stream mode keeps a character split across two chunks whole.
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- reading one body, one chunk at a time
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- runs once, on the way out of the loop
      await reader.cancel()
      throw tooLarge
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** A body's bytes, refused with a 413 once it passes `limit`. */
async function readBodyBytes(request: Request, limit: number): Promise<Uint8Array> {
  const tooLarge = new HttpError(413, `request body is larger than ${limit} bytes`)
  const declared = Number(request.headers.get('content-length') ?? Number.NaN)
  if (declared > limit) {
    await request.body?.cancel()
    throw tooLarge
  }
  if (request.body === null) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- reading one body, one chunk at a time
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- runs once, on the way out of the loop
      await reader.cancel()
      throw tooLarge
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

/**
 * The part that names `uri` in this conversation, when a client may see that
 * part's content. A part the client sees only redacted does not count.
 */
function visibleRef(writer: ConversationWriter, uri: string): ContentPart | undefined {
  for (const node of writer.tree.nodes.values()) {
    for (const part of node.parts) {
      if (part.kind === 'ref' && part.uri === uri && projectContent(part).kind === 'ref') {
        return part
      }
    }
  }
  return undefined
}

async function readJsonBody(request: Request, limit: number): Promise<unknown> {
  return parseJson(await readBodyText(request, limit))
}

/** The conversation a cancel names. A cancel may have no body at all, and then names none. */
async function readCancelBody(
  request: Request,
  limit: number,
): Promise<ConversationId | undefined> {
  const text = await readBodyText(request, limit)
  if (text === '') return undefined
  const fields = expectRecord(parseJson(text))
  if (fields['conversationId'] === undefined) return undefined
  return conversationId(requireString(fields, 'conversationId'))
}

function parseJson(text: string): unknown {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new HttpError(400, `invalid JSON body: ${String(error)}`)
  }
  return parsed
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...RESPONSE_HEADERS, 'Content-Type': 'application/json' },
  })
}

/** The `caught-up` frame's data: the protocol version this connection speaks. */
const CAUGHT_UP_DATA: CaughtUpData = { protocol: CLIENT_PROTOCOL_VERSION }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The one wire encoding for a command that lost, shared by every route that
 * runs one.
 *
 * 410 rather than 409 for a deleted conversation. A stale head is a race the
 * caller can win by retrying from the head it is given; a deleted conversation
 * is not coming back, and telling a client to retry would be a lie.
 */
function rejectionResponse(rejection: Extract<ApplyResult, { ok: false }>): Response {
  if (rejection.reason === 'deleted') return json(410, { error: 'deleted' })
  if (rejection.reason === 'other-agent') {
    return json(409, { error: 'other-agent', agent: rejection.agent })
  }
  return json(409, { error: 'stale-head', actualHead: rejection.actualHead ?? null })
}

/** A command that moved the head, on the wire: where it landed, and at which sequence. */
function applyResultResponse(result: ApplyResult): Response {
  if (!result.ok) return rejectionResponse(result)
  return json(200, { head: result.head, seq: result.seq })
}

/** Whether a conversation command answered no: a refusal, or a response that says so. */
function isRefusal(result: unknown): boolean {
  if (result instanceof Response) return true
  return typeof result === 'object' && result !== null && 'ok' in result && result.ok === false
}

/** What every route that runs a conversation command reads out of the request first. */
interface CommandRequest {
  readonly fields: Record<string, unknown>
  readonly scope: ConversationScope
  readonly context: CommandContext
}

/**
 * Reads the parts every command request carries: which conversation, under
 * what trace, and the body. Who is asking comes from `caller`, never from the
 * body. The body is handed back since each route has its own fields left to
 * read out of it.
 */
async function readCommandRequest(
  request: Request,
  caller: Caller,
  conversationIdParam: string,
  maxBodyBytes: number,
): Promise<CommandRequest> {
  const fields = expectRecord(await readJsonBody(request, maxBodyBytes))
  return {
    fields,
    scope: {
      tenantId: caller.tenantId,
      conversationId: conversationId(conversationIdParam),
    },
    context: {
      traceId: traceFromHeaders(request.headers),
      initiator: 'user',
      principal: caller.principal,
    },
  }
}

/**
 * The refusal for a node id this conversation has never held, or `undefined`
 * for one it has.
 *
 * The writer throws a plain `TypeError` for one, which is right for an
 * in-process caller that can only name a node it saw, and would reach an HTTP
 * client as a 500. A deleted conversation is left alone on purpose, so the
 * command itself answers and the caller gets the same 410 every other route
 * gives instead of a complaint about the id.
 */
function unknownNode(
  writer: ConversationWriter,
  node: NodeId,
  field: string,
): Response | undefined {
  if (writer.deleted || writer.tree.nodes.has(node)) return undefined
  return json(400, { error: `"${field}" is not a node in this conversation` })
}

/**
 * The delta bus key for one conversation.
 *
 * The parts are JSON-encoded. A plain `tenant:conversation` join would give
 * tenant `a` with conversation `b:c` the same key as tenant `a:b` with
 * conversation `c`, and one tenant would see the other's live tokens.
 */
function conversationKey(scope: ConversationScope): string {
  return JSON.stringify([scope.tenantId, scope.conversationId])
}

/** A run this process has in flight, and the conversation it belongs to. */
interface LiveRun {
  readonly controller: AbortController
  readonly conversationId: ConversationId
  /**
   * Who asked to stop it, once somebody has. The abort alone cannot say,
   * because a host that shuts down aborts its runs too.
   */
  cancelledBy?: CommandContext
}

/**
 * The key for a run this process has in flight. The tenant is part of it, so
 * a caller can only see or cancel a run of its own tenant. JSON-encoded for
 * the reason `conversationKey` gives.
 */
function liveRunKey(tenant: TenantId, run: RunId): string {
  return JSON.stringify([tenant, run])
}

function parseSeq(value: string | null): number {
  if (value === null) return 0
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function requireGroup(match: RegExpExecArray, index: number): string {
  const value = match[index]
  if (value === undefined) throw new HttpError(500, 'route capture group missing')
  return decodeURIComponent(value)
}

/**
 * Runs `closeIdle` on a timer, never twice at once.
 *
 * A sweep that is still closing writers when the next tick arrives is skipped
 * rather than queued. Two sweeps overlapping would spend the second chance
 * twice over one interval — one clears the flag, the next closes on it — so a
 * writer would go after one interval instead of two. Nothing unsafe happens
 * either way, since both still skip a leased writer.
 */
function startIdleSweep(
  pool: ConversationPool,
  followed: FollowedConversations,
  intervalMs: number,
): { stop: () => void } {
  let sweeping = false
  const timer = setInterval(() => {
    if (sweeping) return
    sweeping = true
    void pool
      .closeIdle()
      .then(() => followed.releaseIdle((scope) => pool.has(scope)))
      .catch((error: unknown) => {
        // `closeIdle` swallows each writer's own close failure, so reaching
        // here means the sweep itself broke. Nowhere to report it but the log.
        console.error('idle writer sweep failed', error)
      })
      .finally(() => {
        sweeping = false
      })
  }, intervalMs)
  // A forgotten host must not hold the process open, the same as the hub's timers.
  timer.unref()
  return {
    stop: () => {
      clearInterval(timer)
    },
  }
}

/**
 * Where a route's access check happens. `path`: the path names the
 * conversation, and the host checks `action` before the handler runs. `handler`:
 * the path names a run, or nothing, so the handler finds the conversation and
 * checks it. Every route has to say, so a new one cannot skip the question.
 */
type RouteAccess =
  | { readonly at: 'path'; readonly action: ConversationAction }
  | { readonly at: 'handler' }

const READ: RouteAccess = { at: 'path', action: 'read' }
const WRITE: RouteAccess = { at: 'path', action: 'write' }
const DELETE: RouteAccess = { at: 'path', action: 'delete' }
const IN_HANDLER: RouteAccess = { at: 'handler' }

type RouteName =
  | 'list'
  | 'messages'
  | 'skills'
  | 'upload'
  | 'blob'
  | 'branches'
  | 'path'
  | 'deletion'
  | 'stream'
  | 'tool-result'
  | 'tool-decision'
  | 'cancel'
  | 'run'

const ROUTES: readonly {
  readonly name: RouteName
  readonly method: 'GET' | 'POST'
  readonly pattern: RegExp
  readonly access: RouteAccess
}[] = [
  { name: 'list', method: 'GET', pattern: /^\/conversations$/, access: IN_HANDLER },
  {
    name: 'messages',
    method: 'POST',
    pattern: /^\/conversations\/([^/]+)\/messages$/,
    access: WRITE,
  },
  { name: 'skills', method: 'GET', pattern: /^\/conversations\/([^/]+)\/skills$/, access: READ },
  { name: 'upload', method: 'POST', pattern: /^\/conversations\/([^/]+)\/blobs$/, access: WRITE },
  { name: 'blob', method: 'GET', pattern: /^\/conversations\/([^/]+)\/blobs$/, access: READ },
  {
    name: 'branches',
    method: 'POST',
    pattern: /^\/conversations\/([^/]+)\/branches$/,
    access: WRITE,
  },
  { name: 'path', method: 'POST', pattern: /^\/conversations\/([^/]+)\/path$/, access: WRITE },
  {
    name: 'deletion',
    method: 'POST',
    pattern: /^\/conversations\/([^/]+)\/deletion$/,
    access: DELETE,
  },
  { name: 'stream', method: 'GET', pattern: /^\/conversations\/([^/]+)\/stream$/, access: READ },
  {
    name: 'tool-result',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/tool-result$/,
    access: IN_HANDLER,
  },
  {
    name: 'tool-decision',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/tool-decision$/,
    access: IN_HANDLER,
  },
  { name: 'cancel', method: 'POST', pattern: /^\/runs\/([^/]+)\/cancel$/, access: IN_HANDLER },
  { name: 'run', method: 'GET', pattern: /^\/runs\/([^/]+)$/, access: IN_HANDLER },
]

/**
 * Checks a `basePath` once, at startup. A trailing slash is dropped, so
 * `/whorl/` and `/whorl` mean the same prefix.
 */
function normalizeBasePath(value: string | undefined): string {
  if (value === undefined || value === '' || value === '/') return ''
  if (!value.startsWith('/')) throw new TypeError(`basePath must start with "/", got "${value}"`)
  return value.endsWith('/') ? value.slice(0, -1) : value
}

/** The path with the prefix taken off, or undefined when the path is outside it. */
function stripBasePath(basePath: string, pathname: string): string | undefined {
  if (basePath === '') return pathname
  if (pathname === basePath) return '/'
  if (pathname.startsWith(`${basePath}/`)) return pathname.slice(basePath.length)
  return undefined
}

/**
 * Which route a request is for, and the conversation or run id in its path. The
 * list route has no id, and gets an empty one.
 */
function matchRoute(
  method: string,
  pathname: string,
): { readonly name: RouteName; readonly id: string; readonly access: RouteAccess } | undefined {
  for (const route of ROUTES) {
    if (route.method !== method) continue
    const match = route.pattern.exec(pathname)
    if (match === null) continue
    const id = route.name === 'list' ? '' : requireGroup(match, 1)
    return { name: route.name, id, access: route.access }
  }
  return undefined
}

/**
 * The agents a host serves, by name. A host with one unnamed agent keys it by
 * `undefined`, and that key matches only a conversation with no binding.
 */
interface ServedAgents {
  readonly byName: ReadonlyMap<string | undefined, HttpHostAgent>
  readonly defaultAgent: string | undefined
}

/** Refuses a name the log should not carry. */
function checkName(name: string): void {
  if (!isAgentName(name)) {
    throw new TypeError(
      `agent name "${name}" must be letters, digits, ".", "_" or "-", at most 64 characters`,
    )
  }
}

/** Checks the agent options once, at startup, so a typo fails before the first request. */
function servedAgents(options: HttpHostOptions): ServedAgents {
  if (options.agents === undefined) {
    if (options.agent !== undefined) checkName(options.agent)
    return { byName: new Map([[options.agent, options]]), defaultAgent: options.agent }
  }
  const byName = new Map<string | undefined, HttpHostAgent>()
  for (const [name, agent] of Object.entries(options.agents)) {
    checkName(name)
    if (agent.agent !== undefined && agent.agent !== name) {
      throw new TypeError(`agents.${name} is named "${agent.agent}"`)
    }
    byName.set(name, agent)
  }
  if (!byName.has(options.defaultAgent)) {
    throw new TypeError(`defaultAgent "${options.defaultAgent}" is not one of agents`)
  }
  return { byName, defaultAgent: options.defaultAgent }
}

/** The agent a request runs, or the answer that refuses it. */
type AgentChoice =
  | { readonly ok: true; readonly name: string | undefined; readonly agent: HttpHostAgent }
  | { readonly ok: false; readonly response: Response }

function otherAgent(agent: string | undefined): AgentChoice {
  return { ok: false, response: json(409, { error: 'other-agent', agent: agent ?? null }) }
}

/**
 * Picks the agent for a conversation.
 *
 * A bound conversation gets its own agent, and is refused when this host does
 * not serve that agent or the request names another. An unbound conversation
 * gets the agent the request names when nothing has been said in it yet, and
 * the default agent otherwise. A request that names another agent for an
 * unbound conversation with messages is refused, since its messages were
 * written for the default.
 */
function chooseAgent(
  served: ServedAgents,
  conversation: ConversationWriter,
  requested: string | undefined,
): AgentChoice {
  const bound = conversation.agent
  if (bound !== undefined) {
    const agent = served.byName.get(bound)
    if (agent === undefined || (requested !== undefined && requested !== bound)) {
      return otherAgent(bound)
    }
    return { ok: true, name: bound, agent }
  }
  if (requested !== undefined) {
    const agent = served.byName.get(requested)
    if (agent === undefined) {
      return {
        ok: false,
        response: json(400, { error: `this host serves no agent "${requested}"` }),
      }
    }
    if (!conversation.empty && requested !== served.defaultAgent) {
      return otherAgent(served.defaultAgent)
    }
    return { ok: true, name: requested, agent }
  }
  const agent = served.byName.get(served.defaultAgent)
  if (agent === undefined) return otherAgent(undefined)
  return { ok: true, name: served.defaultAgent, agent }
}

/**
 * Whether a client sees the arguments of an agent's calls to one tool. The
 * tool's own `showArguments` wins. Left out, a tool a person has to answer
 * shows them: one the client runs, or one that needs approval. A name the
 * agent has no tool for, such as one it had last year, shows nothing.
 */
function showsArguments(agent: HttpHostAgent | undefined, name: string): boolean {
  const handler = agent?.tools?.get(name)
  const declaration =
    agent?.assembly.tools?.find((tool) => tool.name === name) ?? handler?.declaration
  if (declaration === undefined) return false
  const asks = handler?.needsApproval !== undefined && handler.needsApproval !== false
  return declaration.showArguments ?? (declaration.clientSide === true || asks)
}

/** The optional `agent` field of a message body. */
function readAgent(fields: Record<string, unknown>): string | undefined {
  const value = fields['agent']
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw new HttpError(400, '"agent" must be a non-empty string')
  }
  return value
}

/** The optional `skills` field of a message body: the names of the skills it calls. */
function readSkillNames(fields: Record<string, unknown>): readonly string[] {
  const value = fields['skills']
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new HttpError(400, '"skills" must be a list of names')
  return (value as readonly unknown[]).map((name) => {
    if (typeof name !== 'string' || name === '') {
      throw new HttpError(400, '"skills" must be a list of names')
    }
    return name
  })
}

/**
 * The skills a message calls, read from the agent's own list, for a message
 * that goes after `path`. A name a person cannot call is refused, and the
 * answer is the same whether the skill is hidden or does not exist.
 */
async function calledSkills(
  agent: HttpHostAgent,
  names: readonly string[],
  path: readonly MessageNode[],
): Promise<{ readonly skills?: readonly CalledSkill[] } | { readonly refused: Response }> {
  const [first] = names
  if (first === undefined) return {}
  try {
    if (agent.callableSkills === undefined) throw new UnknownSkillError(first)
    return { skills: await agent.callableSkills.call(names, path) }
  } catch (error) {
    if (!(error instanceof UnknownSkillError)) throw error
    return { refused: json(400, { error: UNKNOWN_SKILL, skill: error.skill }) }
  }
}

/** The fields of a turn or a resume that come from the agent that runs it. */
function agentTurnFields(choice: Extract<AgentChoice, { ok: true }>) {
  const agent = choice.agent
  return {
    ...(choice.name === undefined ? {} : { agent: choice.name }),
    renderer: agent.renderer,
    adapter: agent.adapter,
    model: agent.model,
    modelSettings: agent.modelSettings,
    ...(agent.stepSettings === undefined ? {} : { stepSettings: agent.stepSettings }),
    assembly: agent.assembly,
    tools: agent.tools ?? NO_TOOLS,
    ...(agent.slots === undefined ? {} : { slots: agent.slots }),
    ...(agent.hooks === undefined ? {} : { hooks: agent.hooks }),
    ...(agent.guardrails === undefined ? {} : { guardrails: agent.guardrails }),
    ...(agent.guardrail === undefined ? {} : { guardrail: agent.guardrail }),
    ...(agent.policy === undefined ? {} : { policy: agent.policy }),
  }
}

/**
 * Builds an HTTP host that serves one or more agents over the client protocol.
 *
 * @stable
 */
export function createHttpHost(options: HttpHostOptions): HttpHost {
  const now = options.now ?? Date.now
  const served = servedAgents(options)
  const basePath = normalizeBasePath(options.basePath)
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const cors = corsPolicy(options.allowedOrigins)
  const uploads = uploadPolicy(options.uploads)

  // The notifier connects this host's writers to its stream hub: a flush
  // pokes the hub, and connected clients get the event without waiting for a
  // poll. One instance must reach both sides or the wake path silently
  // degrades to backstop polling.
  const notifier = options.notifier ?? new LocalLogNotifier()
  const hub = new StreamHub(options.driver, {
    notifier,
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
    ...(options.trustedWake === undefined ? {} : { trustedWake: options.trustedWake }),
  })
  const pool = new ConversationPool(options.driver, {
    secretHashKey: options.secretHashKey,
    now,
    notifier,
  })
  const bus = options.bus ?? new RunBus()
  const followed = new FollowedConversations(
    options.driver,
    options.projections?.({ driver: options.driver, hub }) ?? [],
  )

  // Unset means no timer at all, which is the behavior every host had before
  // this option existed: a writer, once opened, stays open until shutdown.
  const idleSweep =
    options.idleWriterSweepMs === undefined
      ? undefined
      : startIdleSweep(pool, followed, options.idleWriterSweepMs)

  // Keyed by `liveRunKey`, so one tenant's run is invisible to another's
  // cancel, tool-result and run-state requests. Each names its conversation,
  // because a cancel names only the run and the access check needs both.
  const liveRuns = new Map<string, LiveRun>()
  // Every run promise still in flight, so `close()` can wait for them to
  // finish writing before closing the writers underneath them, and the
  // conversation each one writes, so the projections can read it to the end.
  const runsInFlight = new Map<Promise<unknown>, ConversationScope>()

  /**
   * Only transient events go on the bus. Durable events are already visible
   * to any reader through the stream hub — publishing them here too would
   * deliver every durable event twice while a stream is connected.
   *
   * This costs no latency in the common case: the writer's flush pokes the
   * hub through the notifier, so a durable event reaches a connected stream
   * as soon as it is readable. The backstop poll only matters when a wake
   * was lost.
   */
  function publishClientEvent(key: string, event: WhorlEvent): void {
    const clientEvent = toClientEvent(event)
    if (clientEvent !== undefined && clientEvent.durability === 'transient') {
      bus.publish(key, clientEvent)
    }
  }

  /**
   * Asks the host's `canAccess` whether this caller may do this, and refuses
   * with a 403 unless it answers exactly `true`. A host with no check lets
   * every caller of the tenant through, with no read of the log.
   *
   * `isNew` comes back for the stream, which has to ask again once somebody
   * starts the conversation it is watching.
   */
  async function requireAccess(
    caller: Caller,
    id: ConversationId,
    action: ConversationAction,
  ): Promise<{ readonly isNew: boolean }> {
    if (options.canAccess === undefined) return { isNew: false }
    const start = await conversationStart(options.driver, {
      tenantId: caller.tenantId,
      conversationId: id,
    })
    if (!(await askAccess(caller, id, action, start))) throw new HttpError(403, ACCESS_DENIED)
    return { isNew: start === undefined }
  }

  /** `start` is what the log says of the conversation's beginning, or `undefined` for a new one. */
  async function askAccess(
    caller: Caller,
    id: ConversationId,
    action: ConversationAction,
    start: { readonly startedBy?: PrincipalId } | undefined,
  ): Promise<boolean> {
    if (options.canAccess === undefined) return true
    const allowed: unknown = await options.canAccess({
      action,
      tenantId: caller.tenantId,
      principal: caller.principal,
      conversationId: id,
      isNew: start === undefined,
      ...(start?.startedBy === undefined ? {} : { startedBy: start.startedBy }),
      ...(caller.hostContext === undefined ? {} : { hostContext: caller.hostContext }),
    })
    // Compared to `true`, because a check written in plain JavaScript can
    // answer with an object or a string, and either would count as a yes.
    return allowed === true
  }

  /**
   * A page of the caller's conversations, most recent first. Rows leave out who
   * started each one, because the client never learns a principal.
   */
  async function handleList(caller: Caller, params: URLSearchParams): Promise<Response> {
    if (options.driver.listRecentConversations === undefined) {
      return json(501, { error: 'not-supported' })
    }
    const requested = params.get('agent') ?? undefined
    if (requested !== undefined && !served.byName.has(requested)) {
      throw new HttpError(400, `this host serves no agent "${requested}"`)
    }
    const archived = ARCHIVED_FILTERS.find((one) => one === (params.get('archived') ?? 'exclude'))
    if (archived === undefined) {
      throw new HttpError(400, `"archived" must be one of: ${ARCHIVED_FILTERS.join(', ')}`)
    }
    const before = readCount(params, 'cursor', Number.MAX_SAFE_INTEGER)

    const keep = async (summary: ConversationSummary): Promise<boolean> => {
      const agent = summary.agent ?? served.defaultAgent
      // A conversation of an agent this host does not serve takes no messages here.
      if (!served.byName.has(agent)) return false
      if (requested !== undefined && agent !== requested) return false
      return await askAccess(caller, summary.conversationId, 'read', summary)
    }
    const page = await listConversationSummaries(options.driver, {
      tenantId: caller.tenantId,
      ...(options.conversationList === 'tenant' ? {} : { principal: caller.principal }),
      archived,
      limit: readCount(params, 'limit', MAX_LIST_LIMIT) ?? DEFAULT_LIST_LIMIT,
      ...(before === undefined ? {} : { before }),
      keep,
    })
    const body: ConversationListPage = {
      conversations: page.conversations.map(({ startedBy: _, ...row }) => row),
      ...(page.next === undefined ? {} : { nextCursor: String(page.next) }),
    }
    return json(200, body)
  }

  /**
   * Runs a command against a leased writer, retrying once when another process
   * has taken the conversation over. The fresh open takes it back and the
   * command gets a clean try.
   * Taken over twice in a row means the other process is actively writing right
   * now, so give up with a 503 and let the client retry.
   *
   * The lease comes back with the result rather than being released here,
   * because the caller keeps the writer past the command: the run it starts
   * writes through the same one. Releasing it is the caller's, on every path.
   * Nothing is left leased when this throws.
   */
  async function withConversation<T>(
    scope: ConversationScope,
    command: (conversation: ConversationWriter) => Promise<T>,
  ): Promise<{ readonly result: T; readonly lease: ConversationLease }> {
    let lease = await leaseOrDeleted(scope)
    try {
      return { result: await decide(lease.conversation, command), lease }
    } catch (error) {
      lease.release()
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      if (!(error instanceof StaleEpochError)) throw error
      lease.evict()
      lease = await leaseOrDeleted(scope)
      try {
        return { result: await decide(lease.conversation, command), lease }
      } catch (retried) {
        lease.release()
        if (retried instanceof StaleEpochError) {
          lease.evict()
          throw new HttpError(503, 'another host is writing this conversation')
        }
        throw retried
      }
    }
  }

  /**
   * Runs a command, and runs it once more when it was refused on an out of date
   * copy of the conversation.
   *
   * A refusal is decided from the writer's own copy and writes nothing, so it
   * never finds out that another process has written since. Only a write does.
   * Catching up settles it without taking the conversation from that process,
   * so a request that is refused anyway disturbs nobody. When the second try
   * goes on to write, the write is rejected and `withConversation` reopens.
   */
  async function decide<T>(
    conversation: ConversationWriter,
    command: (conversation: ConversationWriter) => Promise<T>,
  ): Promise<T> {
    const result = await command(conversation)
    if (!isRefusal(result) || !(await conversation.catchUp(options.driver))) return result
    return command(conversation)
  }

  /**
   * A conversation destroyed before this process ever opened it fails at the
   * open, not at the command — there is no writer to fold a mark from, only a
   * tombstone. It is the same answer either way, so a caller cannot tell
   * whether this host happened to have the writer already.
   */
  async function leaseOrDeleted(scope: ConversationScope): Promise<ConversationLease> {
    try {
      const lease = await pool.lease(scope)
      followed.follow(scope)
      return lease
    } catch (error) {
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      throw error
    }
  }

  /**
   * A message's parts: its text, then its files. The text may be empty only
   * when the message carries a file or calls a skill. Each file is read back from the
   * conversation, so its size and hash are the bytes' own.
   */
  async function messageParts(
    fields: Record<string, unknown>,
    scope: ConversationScope,
  ): Promise<ContentPart[]> {
    const files = readMessageFiles(fields)
    if (typeof files === 'string') throw new HttpError(400, files)
    const text = fields['text']
    if (
      typeof text !== 'string' ||
      (text.length === 0 && files.length === 0 && readSkillNames(fields).length === 0)
    ) {
      throw new HttpError(400, 'missing or invalid "text"')
    }
    const read = await messageFileParts(options.driver, scope, files, uploads)
    if (!read.ok) throw new HttpError(400, read.reason)
    return [...(text === '' ? [] : [inlineText(text, ['user-content'])]), ...read.parts]
  }

  /**
   * The skills this caller may call in this conversation, by name and
   * description. A new conversation answers for the agent its first message
   * would bind it to, so a page can offer the skills before anything is said.
   * Reads the log and opens no writer.
   */
  async function handleListSkills(
    caller: Caller,
    conversationIdParam: string,
    params: URLSearchParams,
  ): Promise<Response> {
    const requested = params.get('agent') ?? undefined
    if (requested !== undefined && !served.byName.has(requested)) {
      throw new HttpError(400, `this host serves no agent "${requested}"`)
    }
    let first: DurableEvent | undefined
    try {
      first = await firstEvent({
        tenantId: caller.tenantId,
        conversationId: conversationId(conversationIdParam),
      })
    } catch (error) {
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      throw error
    }
    const name =
      first === undefined
        ? (requested ?? (await agentForCaller(caller)) ?? served.defaultAgent)
        : agentNameFrom(first)
    const agent = served.byName.get(name)
    if (agent === undefined || (requested !== undefined && requested !== name)) {
      return json(409, { error: 'other-agent', agent: name ?? null })
    }
    const body: SkillList = { skills: agent.callableSkills?.list ?? [] }
    return json(200, body)
  }

  /**
   * Stores one file a client uploads, and answers with what a message names
   * it by. The body is the file's bytes and `Content-Type` is its media type.
   * A `name` query parameter gives its file name.
   *
   * The blob is written before any message names it. A file never sent is a
   * blob nothing names, which the conversation's deletion collects.
   */
  async function handleUpload(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
    params: URLSearchParams,
  ): Promise<Response> {
    const scope: ConversationScope = {
      tenantId: caller.tenantId,
      conversationId: conversationId(conversationIdParam),
    }
    const mediaType = bareMediaType(request.headers.get('content-type'))
    if (mediaType === undefined || !uploads.accepts(mediaType)) {
      await request.body?.cancel()
      return json(415, { error: 'unsupported-media', mediaType: mediaType ?? null })
    }
    const name = params.get('name') ?? undefined
    const badName = checkFileName(name)
    if (badName !== undefined) {
      await request.body?.cancel()
      throw new HttpError(400, badName)
    }
    const data = await readBodyBytes(request, uploads.maxBytes)
    if (data.byteLength === 0) throw new HttpError(400, 'an upload holds at least one byte')
    const lease = await leaseOrDeleted(scope)
    try {
      if (lease.conversation.deleted) throw new HttpError(410, 'deleted')
      const part = await storeFile(
        options.driver,
        scope,
        {
          data,
          mediaType,
          ...(name === undefined ? {} : { name }),
        },
        ['user-content'],
      )
      const uploaded: UploadedFile = {
        uri: part.uri,
        mediaType: part.mediaType,
        bytes: part.bytes,
        hash: part.hash,
        ...(name === undefined ? {} : { name }),
      }
      return json(201, uploaded)
    } catch (error) {
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      throw error
    } finally {
      lease.release()
    }
  }

  /**
   * Serves a file a message in this conversation names, to a caller allowed
   * to see that message's content. A blob no message names, or one whose
   * content the client sees only redacted, answers 404, so a caller cannot
   * learn whether it exists.
   *
   * The answer carries headers that keep a browser from running anything in
   * it: `nosniff`, and a sandbox that blocks scripts, for a file that slipped
   * past the media type list.
   */
  async function handleFetchBlob(
    caller: Caller,
    conversationIdParam: string,
    params: URLSearchParams,
  ): Promise<Response> {
    const scope: ConversationScope = {
      tenantId: caller.tenantId,
      conversationId: conversationId(conversationIdParam),
    }
    const uri = params.get('uri')
    if (uri === null || uri === '') throw new HttpError(400, 'missing "uri"')
    const lease = await leaseOrDeleted(scope)
    let named: ContentPart | undefined
    try {
      if (lease.conversation.deleted) throw new HttpError(410, 'deleted')
      named = visibleRef(lease.conversation, uri)
    } finally {
      lease.release()
    }
    if (named === undefined) return json(404, { error: 'not-found' })
    const bytes = await options.driver.readBlob(scope, uri)
    if (bytes === undefined) return json(404, { error: 'not-found' })
    return new Response(bytes, {
      status: 200,
      headers: {
        ...RESPONSE_HEADERS,
        'Content-Type': named.mediaType,
        'Content-Length': String(bytes.byteLength),
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        // The uri is the content's hash, so the bytes behind it never change.
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    })
  }

  /**
   * The agent the host author chose for this caller's new conversation, or
   * `undefined` for the default. An answer this host cannot serve is the host's
   * bug, so it is reported and never replaced with the default.
   */
  async function agentForCaller(caller: Caller): Promise<string | undefined> {
    const name = await options.agentForNewConversation?.({
      tenantId: caller.tenantId,
      principal: caller.principal,
      ...(caller.hostContext === undefined ? {} : { hostContext: caller.hostContext }),
    })
    if (name !== undefined && !served.byName.has(name)) {
      throw new HttpError(500, `agentForNewConversation answered "${name}", not one of agents`)
    }
    return name
  }

  async function handleSendMessage(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
  ): Promise<Response> {
    const { fields, scope, context } = await readCommandRequest(
      request,
      caller,
      conversationIdParam,
      maxBodyBytes,
    )
    const parts = await messageParts(fields, scope)
    const expectedHeadNodeId = readExpectedHead(fields)
    const requested = readAgent(fields)
    const skillNames = readSkillNames(fields)

    // Kept for the whole request, because the command below can run again and
    // the host author's function should be asked once.
    let forCaller: Promise<string | undefined> | undefined
    const choose = async (writer: ConversationWriter): Promise<AgentChoice> => {
      if (requested === undefined && writer.empty) {
        const name = await (forCaller ??= agentForCaller(caller))
        // Another message may have started the conversation during the wait. The
        // agent that one bound then answers this message too.
        if (writer.empty) return chooseAgent(served, writer, name)
      }
      return chooseAgent(served, writer, requested)
    }

    // The agent is chosen inside the command, against the writer's state at the
    // moment the message lands, so a binding written by a request just ahead in
    // line is the one this request sees.
    const { result: outcome, lease } = await withConversation(scope, async (writer) => {
      const append = async (
        chosen: Extract<AgentChoice, { ok: true }>,
      ): Promise<ApplyResult | { readonly refused: Response }> => {
        // A message the writer will refuse has no need of its skills.
        const called = await calledSkills(
          chosen.agent,
          !writer.deleted && writer.head === expectedHeadNodeId ? skillNames : [],
          currentPath(writer.tree),
        )
        if ('refused' in called) return called
        return writer.appendMessage({
          ...context,
          ...called,
          expectedHeadNodeId,
          role: 'user',
          parts,
          ...(chosen.name === undefined ? {} : { agent: chosen.name }),
        })
      }
      let choice = await choose(writer)
      if (!choice.ok) return choice
      let asked = await append(choice)
      if ('refused' in asked) return { ok: false as const, response: asked.refused }
      // This message named no agent, so it cannot be for the wrong one. Another
      // first message was still being saved when the agent was chosen. Its
      // binding is in place now and never changes, so one more try settles it.
      if (!asked.ok && asked.reason === 'other-agent' && requested === undefined) {
        choice = chooseAgent(served, writer, undefined)
        if (!choice.ok) return choice
        asked = await append(choice)
        if ('refused' in asked) return { ok: false as const, response: asked.refused }
      }
      if (!asked.ok) return { ok: false as const, response: rejectionResponse(asked) }
      return { ok: true as const, choice, asked }
    })
    const conversation = lease.conversation
    if (!outcome.ok) {
      lease.release()
      return outcome.response
    }
    const { choice, asked } = outcome

    // Everything from here down is inside one try, so no throw can leave the
    // lease held. Nothing in it is expected to throw, and "expected" is not a
    // guarantee — a lease released nowhere pins its writer for the life of the
    // process. `release` is idempotent, so this catch and the run's own
    // `finally` may both run.
    try {
      const startedRunId = runId(`run_${ulid()}`)
      const liveKey = liveRunKey(scope.tenantId, startedRunId)
      const controller = new AbortController()
      const live: LiveRun = { controller, conversationId: scope.conversationId }
      liveRuns.set(liveKey, live)
      const key = conversationKey(scope)

      const turn = runTurn({
        driver: options.driver,
        conversation,
        context: { ...context, initiator: 'system', causedBy: asked.eventId },
        ...agentTurnFields(choice),
        ...(caller.hostContext === undefined ? {} : { hostContext: caller.hostContext }),
        runId: startedRunId,
        now,
        signal: controller.signal,
        sink: (event) => publishClientEvent(key, event),
        notifier,
      })
      const run = settleTurn(turn, live, conversation)
      runsInFlight.set(run, scope)
      void run
        .catch((error: unknown) => {
          // Another host took over our writer mid-run. The run stays failed —
          // that is the epoch doing its job — but the pooled writer is dead and
          // must not be handed to the next request.
          if (error instanceof StaleEpochError) lease.evict()
          // Nowhere left to report this to — the stream and `GET /runs/:id` are
          // how a caller learns what happened after the `202`.
          console.error('runTurn failed', error)
        })
        .finally(() => {
          runsInFlight.delete(run)
          // The run held this writer for its whole turn, including a turn that
          // ends by pausing on a client-side tool. Releasing here is what lets a
          // conversation waiting on a human stop holding one open.
          lease.release()
          // Only remove our own controller — a later request for the same run
          // may have registered a newer one that must stay.
          if (liveRuns.get(liveKey)?.controller === controller) {
            liveRuns.delete(liveKey)
          }
        })

      return json(202, { runId: startedRunId, head: asked.head, seq: asked.seq })
    } catch (error) {
      lease.release()
      throw error
    }
  }

  /**
   * Forks at an older node and puts the first message on the new branch.
   *
   * The role is fixed to `user` rather than read off the body, for the reason
   * `POST .../messages` fixes it: a caller that could name a role could write
   * words into the permanent log as the model.
   *
   * It starts no run. The branch and its first message are durable when this
   * answers, and nothing here asks the model for a reply on the new branch.
   */
  async function handleCreateBranch(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
  ): Promise<Response> {
    const { fields, scope, context } = await readCommandRequest(
      request,
      caller,
      conversationIdParam,
      maxBodyBytes,
    )
    const parts = await messageParts(fields, scope)
    const expectedHeadNodeId = readExpectedHead(fields)
    const fromNodeId = nodeId(requireString(fields, 'fromNodeId'))
    const reason = requireOneOf(fields, 'reason', BRANCH_REASONS)
    const skillNames = readSkillNames(fields)

    const { result, lease } = await withConversation<ApplyResult | Response>(
      scope,
      async (writer) => {
        const choice = chooseAgent(served, writer, undefined)
        if (!choice.ok) return choice.response
        const unknown = unknownNode(writer, fromNodeId, 'fromNodeId')
        if (unknown !== undefined) return unknown
        const called = await calledSkills(
          choice.agent,
          !writer.deleted && writer.head === expectedHeadNodeId ? skillNames : [],
          pathTo(writer.tree, fromNodeId),
        )
        if ('refused' in called) return called.refused
        return writer.createBranch({
          ...context,
          ...called,
          expectedHeadNodeId,
          fromNodeId,
          reason,
          role: 'user',
          parts,
        })
      },
    )
    // Nothing holds this writer after the command — no run took it — so the
    // lease goes back before anything else can throw and pin it.
    lease.release()
    return result instanceof Response ? result : applyResultResponse(result)
  }

  /** Moves the head to a node that already exists: a rewind, or a switch between branches. */
  async function handleMovePath(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
  ): Promise<Response> {
    const { fields, scope, context } = await readCommandRequest(
      request,
      caller,
      conversationIdParam,
      maxBodyBytes,
    )
    const expectedHeadNodeId = readExpectedHead(fields)
    const toNodeId = nodeId(requireString(fields, 'toNodeId'))

    const { result, lease } = await withConversation<ApplyResult | Response>(scope, (writer) => {
      const choice = chooseAgent(served, writer, undefined)
      if (!choice.ok) return Promise.resolve(choice.response)
      const unknown = unknownNode(writer, toNodeId, 'toNodeId')
      if (unknown !== undefined) return Promise.resolve(unknown)
      return writer.movePath({ ...context, expectedHeadNodeId, toNodeId })
    })
    lease.release()
    return result instanceof Response ? result : applyResultResponse(result)
  }

  /**
   * Marks the conversation deleted. It takes no further writes from here.
   *
   * Marking is all this does. The bytes go in a second step a host asks for
   * separately, once every registered reader has folded past the mark, so
   * nothing is destroyed on this request and the answer never claims it was.
   *
   * No `expectedHeadNodeId`: deleting a conversation is not a claim about
   * where it got to, and there is no head in the answer for the same reason —
   * a conversation can be deleted before anything was ever said in it.
   *
   * Marking one that is already marked answers 410, the same as every other
   * route reaching a deleted conversation. The caller asked for a thing that
   * has already happened, and there is nothing new to report about it.
   */
  async function handleMarkDeleted(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
  ): Promise<Response> {
    const { fields, scope, context } = await readCommandRequest(
      request,
      caller,
      conversationIdParam,
      maxBodyBytes,
    )
    const reason = requireOneOf(fields, 'reason', DELETION_REASONS)

    const { result, lease } = await withConversation(scope, (writer) =>
      writer.markDeleted({ ...context, reason }),
    )
    lease.release()
    if (!result.ok) return rejectionResponse(result)
    return json(200, { seq: result.seq })
  }

  /**
   * Answers a paused run: a client-side tool's `result`, or a person's
   * `decision` on a call that waits for approval. Both resume the run the
   * same way, and `resumeTurn` refuses the one the run is not waiting for.
   */
  async function handleAnswer(
    request: Request,
    caller: Caller,
    runIdParam: string,
    kind: 'result' | 'decision',
  ): Promise<Response> {
    const fields = expectRecord(await readJsonBody(request, maxBodyBytes))
    const scope: ConversationScope = {
      tenantId: caller.tenantId,
      conversationId: conversationId(requireString(fields, 'conversationId')),
    }
    await requireAccess(caller, scope.conversationId, 'write')
    const answeredCallId = toolCallId(requireString(fields, 'toolCallId'))
    const answered =
      kind === 'result' ? { result: readToolResult(fields) } : { decision: readDecision(fields) }
    const targetRunId = runId(runIdParam)
    const liveKey = liveRunKey(scope.tenantId, targetRunId)

    let lease = await leaseOrDeleted(scope)
    const context: CommandContext = {
      traceId: traceFromHeaders(request.headers),
      initiator: 'user',
      principal: caller.principal,
    }
    // A run that is executing right now can't take a tool result — a paused
    // run has no live controller (its promise settled when it paused), so a
    // controller here means the run is mid-flight. Registering ours anyway
    // would clobber the live run's, breaking cancel for it.
    if (liveRuns.get(liveKey)?.conversationId === scope.conversationId) {
      lease.release()
      return json(409, { error: 'already-running' })
    }
    // The run may have paused in another process, so this writer may not know
    // yet which agent the conversation belongs to.
    try {
      await lease.conversation.catchUp(options.driver)
    } catch (error) {
      lease.release()
      throw error
    }
    // A resume runs the agent the conversation belongs to, the same one whose
    // turn paused.
    const choice = chooseAgent(served, lease.conversation, undefined)
    if (!choice.ok) {
      lease.release()
      return choice.response
    }
    // A run is found only under the caller's tenant and the conversation the
    // body names. Another tenant's run, or a run of a different conversation,
    // has no records there, and answering 404 before anything starts keeps
    // this request from opening a run nobody can finish.
    try {
      const runStream: StreamId = { scope: 'run', ...scope, runId: targetRunId }
      const first = await options.driver.read(runStream, 1, 1)
      if (first.length === 0) {
        lease.release()
        return json(404, { error: 'no-such-run' })
      }
    } catch (error) {
      lease.release()
      throw error
    }
    // Asked again, because another answer or a cancel may have taken the run
    // while the read above was out. Nothing below waits before the run is
    // registered, so this answer is the one that holds.
    if (liveRuns.get(liveKey)?.conversationId === scope.conversationId) {
      lease.release()
      return json(409, { error: 'already-running' })
    }
    // One try over the whole window, for the reason `handleSendMessage` gives.
    try {
      const controller = new AbortController()
      const live: LiveRun = { controller, conversationId: scope.conversationId }
      liveRuns.set(liveKey, live)
      const key = conversationKey(scope)

      const resume = (conversation: ConversationWriter): Promise<void> => {
        const turn = resumeTurn({
          driver: options.driver,
          conversation,
          context,
          ...agentTurnFields(choice),
          ...(caller.hostContext === undefined ? {} : { hostContext: caller.hostContext }),
          runId: targetRunId,
          toolCallId: answeredCallId,
          ...answered,
          now,
          signal: controller.signal,
          sink: (event) => publishClientEvent(key, event),
          notifier,
        })
        return settleTurn(turn, live, conversation)
      }
      const run = resume(lease.conversation).catch(async (error: unknown) => {
        // Another process took the conversation over. When that happened before
        // the answer was used, the run still waits for it, so a fresh writer
        // takes the conversation back and the answer goes in once more.
        if (!(error instanceof StaleEpochError)) throw error
        const events = await readStream(options.driver, {
          scope: 'run',
          ...scope,
          runId: targetRunId,
        })
        if (reconcile(targetRunId, events).pausedToolCallId !== answeredCallId) throw error
        lease.evict()
        lease.release()
        lease = await pool.lease(scope)
        await resume(lease.conversation)
      })
      runsInFlight.set(run, scope)
      void run
        .catch((error: unknown) => {
          // See the same branch in `handleSendMessage`.
          if (error instanceof StaleEpochError) lease.evict()
          console.error('resumeTurn failed', error)
        })
        .finally(() => {
          runsInFlight.delete(run)
          lease.release()
          if (liveRuns.get(liveKey)?.controller === controller) {
            liveRuns.delete(liveKey)
          }
        })
    } catch (error) {
      lease.release()
      throw error
    }

    return json(202, { runId: targetRunId })
  }

  /**
   * Waits for a turn, and stops the run if a cancel arrived too late to abort
   * it. A run can reach its pause just as the cancel lands, and a tool that
   * ignores its signal can carry the run there. The caller of the cancel was
   * told the run would stop, so it must not stay paused.
   */
  async function settleTurn(
    turn: Promise<TurnResult>,
    live: LiveRun,
    conversation: ConversationWriter,
  ): Promise<void> {
    const result = await turn
    if (result.status !== 'suspended' || live.cancelledBy === undefined) return
    await cancelPausedRun({
      driver: options.driver,
      conversation,
      runId: result.runId,
      context: live.cancelledBy,
      notifier,
      now,
    })
  }

  /**
   * Stops a run. One this process is running is aborted. One that is paused is
   * held by no process, so it is ended on its log, and only the conversation
   * the body names says where that log is. A body without `conversationId`
   * therefore reaches running runs only.
   */
  async function handleCancel(
    request: Request,
    caller: Caller,
    runIdParam: string,
  ): Promise<Response> {
    const named = await readCancelBody(request, maxBodyBytes)
    const targetRunId = runId(runIdParam)
    const liveKey = liveRunKey(caller.tenantId, targetRunId)
    const context: CommandContext = {
      traceId: traceFromHeaders(request.headers),
      initiator: 'user',
      principal: caller.principal,
    }
    const liveHere = (): LiveRun | undefined => {
      const live = liveRuns.get(liveKey)
      return named === undefined || live?.conversationId === named ? live : undefined
    }
    const abortLive = (live: LiveRun): Response => {
      live.cancelledBy ??= context
      live.controller.abort()
      return json(202, { runId: targetRunId })
    }

    const target = named ?? liveHere()?.conversationId
    if (target === undefined) return json(404, { error: 'not-running' })
    await requireAccess(caller, target, 'write')
    const live = liveHere()
    if (live !== undefined) return abortLive(live)
    if (named === undefined) return json(404, { error: 'not-running' })

    // Read before a writer is opened. Opening one takes the conversation over
    // from any other process, which must not happen for a run that process is
    // still working on.
    const scope: ConversationScope = { tenantId: caller.tenantId, conversationId: named }
    const events = await readStream(options.driver, {
      scope: 'run',
      ...scope,
      runId: targetRunId,
    })
    if (reconcile(targetRunId, events).pausedToolCallId === undefined) {
      return json(404, { error: 'not-running' })
    }
    // An answer may have resumed the run while the log was read.
    const resumed = liveHere()
    if (resumed !== undefined) return abortLive(resumed)

    // Registered like a running run, so an answer sent while this writes gets
    // a 409 and cannot resume the run underneath it.
    const cancelling: LiveRun = {
      controller: new AbortController(),
      conversationId: named,
      cancelledBy: context,
    }
    liveRuns.set(liveKey, cancelling)
    const ending = withConversation(scope, async (conversation) => {
      if (conversation.deleted) throw new HttpError(410, 'deleted')
      return await cancelPausedRun({
        driver: options.driver,
        conversation,
        runId: targetRunId,
        context,
        notifier,
        now,
      })
    })
    runsInFlight.set(ending, scope)
    try {
      const { result: cancelled, lease } = await ending
      lease.release()
      return cancelled ? json(202, { runId: targetRunId }) : json(404, { error: 'not-running' })
    } finally {
      runsInFlight.delete(ending)
      if (liveRuns.get(liveKey) === cancelling) liveRuns.delete(liveKey)
    }
  }

  async function handleRunState(
    caller: Caller,
    runIdParam: string,
    params: URLSearchParams,
  ): Promise<Response> {
    const conversationParam = params.get('conversationId')
    if (conversationParam === null || conversationParam.length === 0) {
      return json(400, { error: 'missing conversationId' })
    }
    const targetRunId = runId(runIdParam)
    const conversation = conversationId(conversationParam)
    await requireAccess(caller, conversation, 'read')
    const stream: StreamId & { readonly runId: RunId } = {
      scope: 'run',
      tenantId: caller.tenantId,
      conversationId: conversation,
      runId: targetRunId,
    }
    const events = await readStream(options.driver, stream)
    // A `202` from `POST .../messages` is written before the run's first
    // event is durable, so an empty log alone does not mean "no such run" —
    // it could just be a real run that hasn't flushed yet. Only a run this
    // process never started AND has nothing in the log is truly unknown.
    // A live run of another conversation is as unknown here as one that never was.
    const live = liveRuns.get(liveRunKey(caller.tenantId, targetRunId))
    if (events.length === 0 && live?.conversationId !== conversation) {
      return json(404, { error: 'no-such-run' })
    }
    const state = reconcile(targetRunId, events)
    return json(200, {
      runId: state.runId,
      finished: state.finished,
      pausedToolCallId: state.pausedToolCallId ?? null,
      waitingFor: state.pausedFor ?? null,
    })
  }

  /**
   * The agent a conversation's first event says it belongs to. A first event
   * that is not a binding means the default agent. `undefined` for an agent
   * this host does not serve.
   */
  function agentFrom(first: DurableEvent): HttpHostAgent | undefined {
    return served.byName.get(agentNameFrom(first))
  }

  /** The name behind {@link agentFrom}, whether or not this host serves it. */
  function agentNameFrom(first: DurableEvent): string | undefined {
    if (first.type !== CONVERSATION_AGENT_BOUND) return served.defaultAgent
    const name = isRecord(first.payload) ? first.payload['agent'] : undefined
    return typeof name === 'string' ? name : undefined
  }

  /** A conversation's first event, or `undefined` when nobody has started it. */
  async function firstEvent(scope: ConversationScope): Promise<DurableEvent | undefined> {
    const [first] = await options.driver.read({ scope: 'conversation', ...scope }, 1, 1)
    if (first === undefined) return undefined
    const decoded = decodeEvent(first.bytes)
    if (!decoded.ok || decoded.value.durability !== 'durable') {
      throw new Error(`the first event of ${scope.conversationId} cannot be read`)
    }
    return decoded.value
  }

  /**
   * The agent of a conversation that has started. `undefined` when it has not,
   * or when its log cannot be read, which the stream's own tail then reports.
   */
  async function startedAgent(scope: ConversationScope): Promise<HttpHostAgent | undefined> {
    try {
      const first = await firstEvent(scope)
      return first === undefined ? undefined : agentFrom(first)
    } catch {
      return undefined
    }
  }

  /**
   * The live event stream, as a body that is written to while the tails run.
   *
   * The stream stops for whichever comes first: the client goes away (the
   * request's signal aborts, or the reader cancels the body), or the hub shuts
   * down. Each of these ends the tails and drops the delta subscription, so a
   * closed connection holds nothing open.
   *
   * A stream outlives the request that was checked, so `canAccess` is asked
   * again in two cases. A stream opened on a conversation nobody had started
   * asks before it sends that conversation's first event, because somebody else
   * may have started it. Every stream asks each minute, so a person whose
   * access was taken away stops receiving. A no, or a check that throws, ends
   * the stream, and the client's reconnect gets the answer any request would.
   */
  async function handleStream(
    request: Request,
    caller: Caller,
    conversationIdParam: string,
    params: URLSearchParams,
    isNew: boolean,
  ): Promise<Response> {
    const scope: ConversationScope = {
      tenantId: caller.tenantId,
      conversationId: conversationId(conversationIdParam),
    }
    // Its tools say which calls' arguments go out. Until the agent is known,
    // none do.
    let agent = await startedAgent(scope)
    const runIdParam = params.get('runId')
    const watchedRunId =
      runIdParam === null || runIdParam.length === 0 ? undefined : runId(runIdParam)

    const stop = new AbortController()
    let unsubscribe: (() => void) | undefined
    let recheck: NodeJS.Timeout | undefined
    function finish(): void {
      stop.abort()
      clearInterval(recheck)
      unsubscribe?.()
      unsubscribe = undefined
    }
    request.signal.addEventListener('abort', finish, { once: true })
    // A client that left during the read above fired its abort before this
    // listener was there to hear it.
    if (request.signal.aborted) finish()

    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        function write(frame: SseFrame): void {
          // After a cancel the body is closed, and writing to it would throw.
          if (stop.signal.aborted) return
          controller.enqueue(encoder.encode(formatSseFrame(frame)))
        }
        // `waiting`: nobody has started the conversation, so there is nothing
        // to guard but the `caught-up` frame, which says nothing. `asking`: it
        // has started, and frames are held until `canAccess` answers.
        let gate: 'open' | 'waiting' | 'asking' = isNew ? 'waiting' : 'open'
        const held: SseFrame[] = []
        function send(frame: SseFrame): void {
          if (gate === 'open' || (gate === 'waiting' && frame.event === 'caught-up')) {
            write(frame)
            return
          }
          held.push(frame)
          if (gate === 'asking') return
          gate = 'asking'
          void openGate()
        }
        async function openGate(): Promise<void> {
          if (!(await stillAllowed())) {
            end()
            return
          }
          gate = 'open'
          for (const each of held.splice(0)) write(each)
        }
        async function endIfRefused(): Promise<void> {
          if (!(await stillAllowed())) end()
        }
        /** Never rejects. A check that throws counts as a no. */
        async function stillAllowed(): Promise<boolean> {
          try {
            const access = await requireAccess(caller, scope.conversationId, 'read')
            // Still new, though a frame of it is waiting to go out, means the
            // log and the check disagree about who started it.
            return gate !== 'asking' || !access.isNew
          } catch (error) {
            if (!(error instanceof HttpError)) console.error('canAccess failed', error)
            return false
          }
        }
        function end(): void {
          finish()
          try {
            controller.close()
          } catch {
            // Already closed by a cancel. Nothing is left to end.
          }
        }

        const pending = new Set<'conversation' | 'run'>(['conversation'])
        if (watchedRunId !== undefined) pending.add('run')
        function noteCaughtUp(which: 'conversation' | 'run'): void {
          pending.delete(which)
          if (pending.size === 0) send({ event: 'caught-up', data: CAUGHT_UP_DATA })
        }

        function forward(event: DurableEvent): void {
          // A stream opened before the conversation started learns the agent
          // from the first event, which comes ahead of any tool call.
          if (event.runId === undefined && event.seq === 1) agent = agentFrom(event)
          const clientEvent = toClientEvent(event, {
            showArguments: (name) => showsArguments(agent, name),
          })
          if (clientEvent === undefined) return
          send({
            event: clientEvent.type,
            data: clientEvent,
            ...(clientEvent.seq === undefined ? {} : { id: clientEvent.seq }),
          })
        }

        const conversationStream: StreamId = { scope: 'conversation', ...scope }
        const tails = [
          tailStream(
            hub,
            conversationStream,
            parseSeq(params.get('sinceConversationSeq')) + 1,
            forward,
            {
              signal: stop.signal,
              onCaughtUp: () => {
                noteCaughtUp('conversation')
              },
            },
          ),
        ]
        if (watchedRunId !== undefined) {
          const runStream: StreamId = { scope: 'run', ...scope, runId: watchedRunId }
          tails.push(
            tailStream(hub, runStream, parseSeq(params.get('sinceRunSeq')) + 1, forward, {
              signal: stop.signal,
              onCaughtUp: () => {
                noteCaughtUp('run')
              },
            }),
          )
        }

        // A client that left before this ran has already aborted `stop`, and
        // `finish` has nothing to drop yet. Subscribing now would leak.
        if (!stop.signal.aborted) {
          unsubscribe = bus.subscribe(conversationKey(scope), (event: ClientEvent) => {
            send({ event: event.type, data: event })
          })
        }

        if (options.canAccess !== undefined && !stop.signal.aborted) {
          recheck = setInterval(() => void endIfRefused(), ACCESS_RECHECK_MS)
          recheck.unref()
        }

        void Promise.all(tails).then(end, (error: unknown) => {
          console.error('stream failed', error)
          end()
        })
      },
      cancel() {
        finish()
      },
    })

    return new Response(body, { status: 200, headers: { ...SSE_HEADERS, ...RESPONSE_HEADERS } })
  }

  // A record over every route name, so the compiler refuses a route with no handler.
  const routeHandlers: Record<
    RouteName,
    (
      request: Request,
      caller: Caller,
      id: string,
      params: URLSearchParams,
      isNew: boolean,
    ) => Response | Promise<Response>
  > = {
    list: (_request, caller, _id, params) => handleList(caller, params),
    messages: (request, caller, id) => handleSendMessage(request, caller, id),
    skills: (_request, caller, id, params) => handleListSkills(caller, id, params),
    upload: (request, caller, id, params) => handleUpload(request, caller, id, params),
    blob: (_request, caller, id, params) => handleFetchBlob(caller, id, params),
    branches: (request, caller, id) => handleCreateBranch(request, caller, id),
    path: (request, caller, id) => handleMovePath(request, caller, id),
    deletion: (request, caller, id) => handleMarkDeleted(request, caller, id),
    stream: (request, caller, id, params, isNew) =>
      handleStream(request, caller, id, params, isNew),
    'tool-result': (request, caller, id) => handleAnswer(request, caller, id, 'result'),
    'tool-decision': (request, caller, id) => handleAnswer(request, caller, id, 'decision'),
    cancel: (request, caller, id) => handleCancel(request, caller, id),
    run: (_request, caller, id, params) => handleRunState(caller, id, params),
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method

    // A browser sends a preflight with no credentials at all, so asking who
    // is calling here would refuse every cross-origin caller.
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: RESPONSE_HEADERS })

    const pathname = stripBasePath(basePath, url.pathname)
    const matched = pathname === undefined ? undefined : matchRoute(method, pathname)
    // An unknown path is answered before the resolver runs, so the resolver
    // only ever sees requests for these routes.
    if (matched === undefined) return json(404, { error: 'not-found' })

    // Before the resolver, so an app too old to be served hears "update"
    // and never a credential error it cannot fix.
    const protocol = parseProtocolVersion(request.headers.get(CLIENT_PROTOCOL_HEADER))
    if (protocol === undefined || !SUPPORTED_PROTOCOLS.includes(protocol)) {
      const refusal: UnsupportedProtocolBody = {
        error: UNSUPPORTED_PROTOCOL,
        supported: SUPPORTED_PROTOCOLS,
      }
      return json(406, refusal)
    }

    const caller = await resolveCaller(options.identity, {
      method,
      url,
      headers: request.headers,
    })

    const { isNew } =
      matched.access.at === 'path'
        ? await requireAccess(caller, conversationId(matched.id), matched.access.action)
        : { isNew: false }

    return await routeHandlers[matched.name](request, caller, matched.id, url.searchParams, isNew)
  }

  /** Never rejects. Every failure becomes a JSON error response with its status. */
  const fetchHandler = async (request: Request): Promise<Response> => {
    const response = await answer(request)
    // Added here, once, so every answer carries them: success, error and preflight alike.
    for (const [name, value] of Object.entries(corsHeaders(cors, request.headers.get('origin')))) {
      response.headers.set(name, value)
    }
    return response
  }

  async function answer(request: Request): Promise<Response> {
    try {
      return await route(request)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('request failed', error)
      return json(status, { error: errorMessage(error) })
    }
  }

  return {
    fetch: fetchHandler,
    requestListener: toRequestListener(fetchHandler),
    async close() {
      // First, so no sweep can start while shutdown waits below. Those runs
      // hold leases and a sweep would leave them alone, but relying on a second
      // mechanism for that is worse than not asking the question.
      idleSweep?.stop()
      for (const run of liveRuns.values()) run.controller.abort()
      // Let aborted runs finish writing their cancellation events before the
      // writers underneath them are closed.
      const finishing = [...runsInFlight.values()]
      await Promise.allSettled(runsInFlight.keys())
      // Before the hub, because the projections read through it.
      await followed.close(finishing)
      // The hub before the pool, and both before the caller closes the
      // driver — a tail read must never land on a closed driver.
      await hub.close()
      await pool.closeAll()
    },
  }
}
