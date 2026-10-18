/**
 * The HTTP host: eight routes over the conversation commands and
 * `runTurn`/`resumeTurn`, redacted through `packages/client` on the way out.
 *
 * No auth. A caller supplies `tenantId`/`principal` directly in the request
 * body or query string, trusted as-is — see the plan this package was built
 * against for why that's the right call for now (the storage layer
 * underneath is itself scoped "single-user development and test").
 *
 * Two routes don't wait for the run they start (`POST .../messages`,
 * `POST .../tool-result`): they respond as soon as the one write they're
 * responsible for is durable, and let the stream endpoint carry the rest.
 * That's deliberate — a turn can take a while, and there is no reason to hold
 * an HTTP request open for it when SSE already exists for exactly this.
 *
 * Three routes start no run at all (`POST .../branches`, `POST .../path`,
 * `POST .../deletion`). Each is one command against the conversation, and that
 * command's write is on disk before the route answers, so there is nothing
 * left in flight for the caller to wait on.
 */

import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import type { ClientEvent } from '@rharvey/whorl-client'
import { toClientEvent } from '@rharvey/whorl-client'
import type {
  ApplyResult,
  BranchReason,
  CommandContext,
  ConversationWriter,
  DeletionReason,
  SecretHashKey,
} from '@rharvey/whorl-conversation'
import {
  conversationId,
  nodeId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  ulid,
  type DurableEvent,
  type NodeId,
  type PrincipalId,
  type RunId,
  type WhorlEvent,
} from '@rharvey/whorl-events'
import {
  LocalLogNotifier,
  StaleEpochError,
  StreamDestroyedError,
  StreamHub,
  type ConversationScope,
  type LogNotifier,
  type StorageDriver,
  type StreamId,
} from '@rharvey/whorl-log'
import {
  inlineText,
  readStream,
  reconcile,
  resumeTurn,
  runTurn,
  type AssemblyConfig,
  type ModelAdapter,
  type Renderer,
  type SamplingParams,
  type StepSettingsFunction,
} from '@rharvey/whorl-run'
import { NO_TOOLS, type ToolRegistry, type ToolResult } from '@rharvey/whorl-tools'
import { ConversationPool, type ConversationLease } from './conversation-pool.js'
import { RunBus, type DeltaBus } from './run-bus.js'
import { startSse, writeSseEvent } from './sse.js'
import { tailStream } from './tail.js'
import { traceFromRequest } from './trace.js'

/**
 * `*` is deliberate, not an oversight: this host already trusts whatever
 * `tenantId`/`principal` a caller sends with no auth and no cookies, so a
 * permissive origin adds no new exposure. A host that adds real auth later
 * should tighten this then.
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  // `traceparent` is listed so a browser's preflight lets it through. Without
  // it a cross-origin caller cannot hand this host a trace to join.
  'Access-Control-Allow-Headers': 'Content-Type, traceparent',
} as const

export interface HttpHostOptions {
  readonly driver: StorageDriver
  readonly secretHashKey: SecretHashKey
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  /** Per-step model, sampling and tool choice, handed to every turn and every resume. */
  readonly stepSettings?: StepSettingsFunction
  readonly assembly: AssemblyConfig
  readonly tools?: ToolRegistry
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
  /** Passed to the hub: start every stream on the slow backstop. See `StreamHubOptions`. */
  readonly trustedWake?: boolean
  /**
   * How often to look for pooled conversation writers nothing is using. Unset
   * means never, which is what every host got before this existed.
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
   */
  readonly idleWriterSweepMs?: number
}

export interface HttpHost {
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

/** `principalId` rejects an email-shaped value with a plain `TypeError` — turn that into a normal `400`. */
function requirePrincipal(fields: Record<string, unknown>): PrincipalId {
  const raw = requireString(fields, 'principal')
  try {
    return principalId(raw)
  } catch (error) {
    throw new HttpError(400, errorMessage(error))
  }
}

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

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no encoding is set, so this yields Buffer chunks, never strings
    chunks.push(chunk as Buffer)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    throw new HttpError(400, `invalid JSON body: ${String(error)}`)
  }
  return parsed
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...CORS_HEADERS, 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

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
function writeRejection(res: ServerResponse, rejection: Extract<ApplyResult, { ok: false }>): void {
  if (rejection.reason === 'deleted') {
    writeJson(res, 410, { error: 'deleted' })
    return
  }
  writeJson(res, 409, { error: 'stale-head', actualHead: rejection.actualHead ?? null })
}

/** A command that moved the head, on the wire: where it landed, and at which sequence. */
function writeApplyResult(res: ServerResponse, result: ApplyResult): void {
  if (!result.ok) {
    writeRejection(res, result)
    return
  }
  writeJson(res, 200, { head: result.head, seq: result.seq })
}

/** What every route that runs a conversation command reads out of the request first. */
interface CommandRequest {
  readonly fields: Record<string, unknown>
  readonly scope: ConversationScope
  readonly context: CommandContext
}

/**
 * Reads the parts every command request carries: which conversation, who is
 * asking, and under what trace. The body is handed back too, since each route
 * has its own fields left to read out of it.
 */
async function readCommandRequest(
  req: IncomingMessage,
  conversationIdParam: string,
): Promise<CommandRequest> {
  const fields = expectRecord(await readJsonBody(req))
  return {
    fields,
    scope: {
      tenantId: tenantId(requireString(fields, 'tenantId')),
      conversationId: conversationId(conversationIdParam),
    },
    context: {
      traceId: traceFromRequest(req),
      initiator: 'user',
      principal: requirePrincipal(fields),
    },
  }
}

/**
 * Refuses a node id this conversation has never held.
 *
 * The writer throws a plain `TypeError` for one, which is right for an
 * in-process caller that can only name a node it saw, and would reach an HTTP
 * client as a 500. A deleted conversation is left alone on purpose, so the
 * command itself answers and the caller gets the same 410 every other route
 * gives instead of a complaint about the id.
 */
function requireKnownNode(writer: ConversationWriter, node: NodeId, field: string): void {
  if (writer.deleted || writer.tree.nodes.has(node)) return
  throw new HttpError(400, `"${field}" is not a node in this conversation`)
}

function conversationKey(scope: ConversationScope): string {
  return `${scope.tenantId}:${scope.conversationId}`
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
function startIdleSweep(pool: ConversationPool, intervalMs: number): { stop: () => void } {
  let sweeping = false
  const timer = setInterval(() => {
    if (sweeping) return
    sweeping = true
    void pool
      .closeIdle()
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

const MESSAGES_ROUTE = /^\/conversations\/([^/]+)\/messages$/
const BRANCHES_ROUTE = /^\/conversations\/([^/]+)\/branches$/
const PATH_ROUTE = /^\/conversations\/([^/]+)\/path$/
const DELETION_ROUTE = /^\/conversations\/([^/]+)\/deletion$/
const STREAM_ROUTE = /^\/conversations\/([^/]+)\/stream$/
const TOOL_RESULT_ROUTE = /^\/runs\/([^/]+)\/tool-result$/
const CANCEL_ROUTE = /^\/runs\/([^/]+)\/cancel$/
const RUN_ROUTE = /^\/runs\/([^/]+)$/

export function createHttpHost(options: HttpHostOptions): HttpHost {
  const now = options.now ?? Date.now
  const tools = options.tools ?? NO_TOOLS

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

  // Unset means no timer at all, which is the behavior every host had before
  // this option existed: a writer, once opened, stays open until shutdown.
  const idleSweep =
    options.idleWriterSweepMs === undefined
      ? undefined
      : startIdleSweep(pool, options.idleWriterSweepMs)

  const abortControllers = new Map<RunId, AbortController>()
  // Every run promise still in flight, so `close()` can wait for them to
  // finish writing before closing the writers underneath them.
  const runsInFlight = new Set<Promise<unknown>>()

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
   * Runs a command against a leased writer, retrying once when another process
   * has fenced it — the fresh open re-fences and the command gets a clean try.
   * Fenced twice in a row means the other process is actively writing right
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
      return { result: await command(lease.conversation), lease }
    } catch (error) {
      lease.release()
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      if (!(error instanceof StaleEpochError)) throw error
      pool.evict(scope)
      lease = await leaseOrDeleted(scope)
      try {
        return { result: await command(lease.conversation), lease }
      } catch (retried) {
        lease.release()
        if (retried instanceof StaleEpochError) {
          pool.evict(scope)
          throw new HttpError(503, 'another host is writing this conversation')
        }
        throw retried
      }
    }
  }

  /**
   * A conversation destroyed before this process ever opened it fails at the
   * open, not at the command — there is no writer to fold a mark from, only a
   * tombstone. It is the same answer either way, so a caller cannot tell
   * whether this host happened to have the writer already.
   */
  async function leaseOrDeleted(scope: ConversationScope): Promise<ConversationLease> {
    try {
      return await pool.lease(scope)
    } catch (error) {
      if (error instanceof StreamDestroyedError) throw new HttpError(410, 'deleted')
      throw error
    }
  }

  async function handleSendMessage(
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
  ): Promise<void> {
    const { fields, scope, context } = await readCommandRequest(req, conversationIdParam)
    const text = requireString(fields, 'text')
    const expectedHeadNodeId = readExpectedHead(fields)

    const { result: asked, lease } = await withConversation(scope, (writer) =>
      writer.appendMessage({
        ...context,
        expectedHeadNodeId,
        role: 'user',
        parts: [inlineText(text, ['user-content'])],
      }),
    )
    const conversation = lease.conversation
    if (!asked.ok) {
      lease.release()
      writeRejection(res, asked)
      return
    }

    // Everything from here down is inside one try, so no throw can leave the
    // lease held. Nothing in it is expected to throw, and "expected" is not a
    // guarantee — a lease released nowhere pins its writer for the life of the
    // process. `release` is idempotent, so this catch and the run's own
    // `finally` may both run.
    try {
      const startedRunId = runId(`run_${ulid()}`)
      const controller = new AbortController()
      abortControllers.set(startedRunId, controller)
      const key = conversationKey(scope)

      const run = runTurn({
        driver: options.driver,
        conversation,
        context: { ...context, initiator: 'system', causedBy: asked.eventId },
        renderer: options.renderer,
        adapter: options.adapter,
        model: options.model,
        sampling: options.sampling,
        ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
        assembly: options.assembly,
        tools,
        runId: startedRunId,
        now,
        signal: controller.signal,
        sink: (event) => publishClientEvent(key, event),
        notifier,
      })
      runsInFlight.add(run)
      void run
        .catch((error: unknown) => {
          // Another host fenced our writer mid-run. The run stays failed —
          // that is fencing doing its job — but the pooled writer is dead and
          // must not be handed to the next request.
          if (error instanceof StaleEpochError) pool.evict(scope)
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
          if (abortControllers.get(startedRunId) === controller) {
            abortControllers.delete(startedRunId)
          }
        })

      writeJson(res, 202, { runId: startedRunId, head: asked.head, seq: asked.seq })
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
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
  ): Promise<void> {
    const { fields, scope, context } = await readCommandRequest(req, conversationIdParam)
    const text = requireString(fields, 'text')
    const expectedHeadNodeId = readExpectedHead(fields)
    const fromNodeId = nodeId(requireString(fields, 'fromNodeId'))
    const reason = requireOneOf(fields, 'reason', BRANCH_REASONS)

    const { result, lease } = await withConversation(scope, (writer) => {
      requireKnownNode(writer, fromNodeId, 'fromNodeId')
      return writer.createBranch({
        ...context,
        expectedHeadNodeId,
        fromNodeId,
        reason,
        role: 'user',
        parts: [inlineText(text, ['user-content'])],
      })
    })
    // Nothing holds this writer after the command — no run took it — so the
    // lease goes back before anything else can throw and pin it.
    lease.release()
    writeApplyResult(res, result)
  }

  /** Moves the head to a node that already exists: a rewind, or a switch between branches. */
  async function handleMovePath(
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
  ): Promise<void> {
    const { fields, scope, context } = await readCommandRequest(req, conversationIdParam)
    const expectedHeadNodeId = readExpectedHead(fields)
    const toNodeId = nodeId(requireString(fields, 'toNodeId'))

    const { result, lease } = await withConversation(scope, (writer) => {
      requireKnownNode(writer, toNodeId, 'toNodeId')
      return writer.movePath({ ...context, expectedHeadNodeId, toNodeId })
    })
    lease.release()
    writeApplyResult(res, result)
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
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
  ): Promise<void> {
    const { fields, scope, context } = await readCommandRequest(req, conversationIdParam)
    const reason = requireOneOf(fields, 'reason', DELETION_REASONS)

    const { result, lease } = await withConversation(scope, (writer) =>
      writer.markDeleted({ ...context, reason }),
    )
    lease.release()
    if (!result.ok) {
      writeRejection(res, result)
      return
    }
    writeJson(res, 200, { seq: result.seq })
  }

  async function handleToolResult(
    req: IncomingMessage,
    res: ServerResponse,
    runIdParam: string,
  ): Promise<void> {
    const fields = expectRecord(await readJsonBody(req))
    const scope: ConversationScope = {
      tenantId: tenantId(requireString(fields, 'tenantId')),
      conversationId: conversationId(requireString(fields, 'conversationId')),
    }
    const principal = requirePrincipal(fields)
    const answeredCallId = toolCallId(requireString(fields, 'toolCallId'))
    const result = readToolResult(fields)
    const targetRunId = runId(runIdParam)

    const lease = await leaseOrDeleted(scope)
    const conversation = lease.conversation
    const context: CommandContext = {
      traceId: traceFromRequest(req),
      initiator: 'user',
      principal,
    }
    // A run that is executing right now can't take a tool result — a paused
    // run has no live controller (its promise settled when it paused), so a
    // controller here means the run is mid-flight. Registering ours anyway
    // would clobber the live run's, breaking cancel for it.
    if (abortControllers.has(targetRunId)) {
      lease.release()
      writeJson(res, 409, { error: 'already-running' })
      return
    }
    // One try over the whole window, for the reason `handleSendMessage` gives.
    try {
      const controller = new AbortController()
      abortControllers.set(targetRunId, controller)
      const key = conversationKey(scope)

      const run = resumeTurn({
        driver: options.driver,
        conversation,
        context,
        renderer: options.renderer,
        adapter: options.adapter,
        model: options.model,
        sampling: options.sampling,
        ...(options.stepSettings === undefined ? {} : { stepSettings: options.stepSettings }),
        assembly: options.assembly,
        tools,
        runId: targetRunId,
        toolCallId: answeredCallId,
        result,
        now,
        signal: controller.signal,
        sink: (event) => publishClientEvent(key, event),
        notifier,
      })
      runsInFlight.add(run)
      void run
        .catch((error: unknown) => {
          // See the same branch in `handleSendMessage`.
          if (error instanceof StaleEpochError) pool.evict(scope)
          console.error('resumeTurn failed', error)
        })
        .finally(() => {
          runsInFlight.delete(run)
          lease.release()
          if (abortControllers.get(targetRunId) === controller) {
            abortControllers.delete(targetRunId)
          }
        })
    } catch (error) {
      lease.release()
      throw error
    }

    writeJson(res, 202, { runId: targetRunId })
  }

  function handleCancel(res: ServerResponse, runIdParam: string): void {
    const controller = abortControllers.get(runId(runIdParam))
    if (controller === undefined) {
      writeJson(res, 404, { error: 'not-running' })
      return
    }
    controller.abort()
    writeJson(res, 202, { runId: runIdParam })
  }

  async function handleRunState(
    res: ServerResponse,
    runIdParam: string,
    params: URLSearchParams,
  ): Promise<void> {
    const tenantParam = params.get('tenantId')
    const conversationParam = params.get('conversationId')
    if (
      tenantParam === null ||
      tenantParam.length === 0 ||
      conversationParam === null ||
      conversationParam.length === 0
    ) {
      writeJson(res, 400, { error: 'missing tenantId or conversationId' })
      return
    }
    const targetRunId = runId(runIdParam)
    const stream: StreamId & { readonly runId: RunId } = {
      scope: 'run',
      tenantId: tenantId(tenantParam),
      conversationId: conversationId(conversationParam),
      runId: targetRunId,
    }
    const events = await readStream(options.driver, stream)
    // A `202` from `POST .../messages` is written before the run's first
    // event is durable, so an empty log alone does not mean "no such run" —
    // it could just be a real run that hasn't flushed yet. Only a run this
    // process never started AND has nothing in the log is truly unknown.
    if (events.length === 0 && !abortControllers.has(targetRunId)) {
      writeJson(res, 404, { error: 'no-such-run' })
      return
    }
    const state = reconcile(targetRunId, events)
    writeJson(res, 200, {
      runId: state.runId,
      finished: state.finished,
      pausedToolCallId: state.pausedToolCallId ?? null,
    })
  }

  async function handleStream(
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
    params: URLSearchParams,
  ): Promise<void> {
    const tenantParam = params.get('tenantId')
    if (tenantParam === null || tenantParam.length === 0) {
      writeJson(res, 400, { error: 'missing tenantId' })
      return
    }
    const scope: ConversationScope = {
      tenantId: tenantId(tenantParam),
      conversationId: conversationId(conversationIdParam),
    }
    const runIdParam = params.get('runId')
    const watchedRunId =
      runIdParam === null || runIdParam.length === 0 ? undefined : runId(runIdParam)

    startSse(res, CORS_HEADERS)

    const controller = new AbortController()
    req.on('close', () => {
      controller.abort()
    })

    const pending = new Set<'conversation' | 'run'>(['conversation'])
    if (watchedRunId !== undefined) pending.add('run')
    function noteCaughtUp(which: 'conversation' | 'run'): void {
      pending.delete(which)
      if (pending.size === 0) writeSseEvent(res, { event: 'caught-up', data: {} })
    }

    function forward(event: DurableEvent): void {
      const clientEvent = toClientEvent(event)
      if (clientEvent === undefined) return
      writeSseEvent(res, {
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
          signal: controller.signal,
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
          signal: controller.signal,
          onCaughtUp: () => {
            noteCaughtUp('run')
          },
        }),
      )
    }

    const unsubscribe = bus.subscribe(conversationKey(scope), (event: ClientEvent) => {
      writeSseEvent(res, { event: event.type, data: event })
    })
    req.on('close', () => {
      unsubscribe()
    })

    await Promise.all(tails)
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const method = req.method ?? 'GET'

    if (method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS)
      res.end()
      return
    }

    const messagesMatch = method === 'POST' ? MESSAGES_ROUTE.exec(url.pathname) : null
    if (messagesMatch !== null) {
      await handleSendMessage(req, res, requireGroup(messagesMatch, 1))
      return
    }

    const branchesMatch = method === 'POST' ? BRANCHES_ROUTE.exec(url.pathname) : null
    if (branchesMatch !== null) {
      await handleCreateBranch(req, res, requireGroup(branchesMatch, 1))
      return
    }

    const pathMatch = method === 'POST' ? PATH_ROUTE.exec(url.pathname) : null
    if (pathMatch !== null) {
      await handleMovePath(req, res, requireGroup(pathMatch, 1))
      return
    }

    const deletionMatch = method === 'POST' ? DELETION_ROUTE.exec(url.pathname) : null
    if (deletionMatch !== null) {
      await handleMarkDeleted(req, res, requireGroup(deletionMatch, 1))
      return
    }

    const streamMatch = method === 'GET' ? STREAM_ROUTE.exec(url.pathname) : null
    if (streamMatch !== null) {
      const conversationIdParam = requireGroup(streamMatch, 1)
      void handleStream(req, res, conversationIdParam, url.searchParams).catch((error: unknown) => {
        console.error('stream failed', error)
        if (!res.headersSent)
          writeJson(res, error instanceof HttpError ? error.status : 500, {
            error: errorMessage(error),
          })
        else res.end()
      })
      return
    }

    const toolResultMatch = method === 'POST' ? TOOL_RESULT_ROUTE.exec(url.pathname) : null
    if (toolResultMatch !== null) {
      await handleToolResult(req, res, requireGroup(toolResultMatch, 1))
      return
    }

    const cancelMatch = method === 'POST' ? CANCEL_ROUTE.exec(url.pathname) : null
    if (cancelMatch !== null) {
      handleCancel(res, requireGroup(cancelMatch, 1))
      return
    }

    const runMatch = method === 'GET' ? RUN_ROUTE.exec(url.pathname) : null
    if (runMatch !== null) {
      await handleRunState(res, requireGroup(runMatch, 1), url.searchParams)
      return
    }

    writeJson(res, 404, { error: 'not-found' })
  }

  const requestListener: RequestListener = (req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end()
        return
      }
      const status = error instanceof HttpError ? error.status : 500
      if (status === 500) console.error('request failed', error)
      writeJson(res, status, { error: errorMessage(error) })
    })
  }

  return {
    requestListener,
    async close() {
      // First, so no sweep can start while shutdown waits below. Those runs
      // hold leases and a sweep would leave them alone, but relying on a second
      // mechanism for that is worse than not asking the question.
      idleSweep?.stop()
      for (const controller of abortControllers.values()) controller.abort()
      // Let aborted runs finish writing their cancellation events before the
      // writers underneath them are closed.
      await Promise.allSettled(runsInFlight)
      // The hub before the pool, and both before the caller closes the
      // driver — a tail read must never land on a closed driver.
      await hub.close()
      await pool.closeAll()
    },
  }
}
