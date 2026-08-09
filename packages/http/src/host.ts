/**
 * The HTTP host: five routes over `runTurn`/`resumeTurn`, redacted through
 * `packages/client` on the way out.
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
 */

import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'
import type { ClientEvent } from '@rharvey/whorl-client'
import { toClientEvent } from '@rharvey/whorl-client'
import type { CommandContext, SecretHashKey } from '@rharvey/whorl-conversation'
import {
  conversationId,
  nodeId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  ulid,
  type DurableEvent,
  type NodeId,
  type PrincipalId,
  type RunId,
  type WhorlEvent,
} from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver, StreamId } from '@rharvey/whorl-log'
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
} from '@rharvey/whorl-run'
import { NO_TOOLS, type ToolRegistry, type ToolResult } from '@rharvey/whorl-tools'
import { ConversationPool } from './conversation-pool.js'
import { RunBus } from './run-bus.js'
import { startSse, writeSseEvent } from './sse.js'
import { tailStream } from './tail.js'

const DEFAULT_POLL_INTERVAL_MS = 200

/**
 * `*` is deliberate, not an oversight: this host already trusts whatever
 * `tenantId`/`principal` a caller sends with no auth and no cookies, so a
 * permissive origin adds no new exposure. A host that adds real auth later
 * should tighten this then.
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
} as const

export interface HttpHostOptions {
  readonly driver: StorageDriver
  readonly secretHashKey: SecretHashKey
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  readonly assembly: AssemblyConfig
  readonly tools?: ToolRegistry
  readonly now?: () => number
  readonly pollIntervalMs?: number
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

const MESSAGES_ROUTE = /^\/conversations\/([^/]+)\/messages$/
const STREAM_ROUTE = /^\/conversations\/([^/]+)\/stream$/
const TOOL_RESULT_ROUTE = /^\/runs\/([^/]+)\/tool-result$/
const CANCEL_ROUTE = /^\/runs\/([^/]+)\/cancel$/
const RUN_ROUTE = /^\/runs\/([^/]+)$/

export function createHttpHost(options: HttpHostOptions): HttpHost {
  const now = options.now ?? Date.now
  const tools = options.tools ?? NO_TOOLS
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS

  const pool = new ConversationPool(options.driver, { secretHashKey: options.secretHashKey, now })
  const bus = new RunBus()
  const abortControllers = new Map<RunId, AbortController>()
  // Every run promise still in flight, so `close()` can wait for them to
  // finish writing before closing the writers underneath them.
  const runsInFlight = new Set<Promise<unknown>>()

  /**
   * Only transient events go on the bus. Durable events are already visible
   * to any reader via `tailStream` polling the log — publishing them here too
   * would deliver every durable event twice while a stream is connected.
   *
   * Cost: a durable event now reaches a live-connected stream on the next
   * poll tick (`pollIntervalMs`, default 200ms) instead of instantly. That's
   * a latency cost on an already-polled channel, not a correctness one —
   * worth it to make "every durable event arrives exactly once" a real
   * guarantee instead of a best effort.
   */
  function publishClientEvent(key: string, event: WhorlEvent): void {
    const clientEvent = toClientEvent(event)
    if (clientEvent !== undefined && clientEvent.durability === 'transient') {
      bus.publish(key, clientEvent)
    }
  }

  async function handleSendMessage(
    req: IncomingMessage,
    res: ServerResponse,
    conversationIdParam: string,
  ): Promise<void> {
    const fields = expectRecord(await readJsonBody(req))
    const scope: ConversationScope = {
      tenantId: tenantId(requireString(fields, 'tenantId')),
      conversationId: conversationId(conversationIdParam),
    }
    const principal = requirePrincipal(fields)
    const text = requireString(fields, 'text')
    const expectedHeadNodeId = readExpectedHead(fields)

    const conversation = await pool.get(scope)
    const context: CommandContext = {
      traceId: traceId(`trace_${ulid()}`),
      initiator: 'user',
      principal,
    }

    const asked = await conversation.appendMessage({
      ...context,
      expectedHeadNodeId,
      role: 'user',
      parts: [inlineText(text, ['user-content'])],
    })
    if (!asked.ok) {
      writeJson(res, 409, { error: 'stale-head', actualHead: asked.actualHead ?? null })
      return
    }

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
      assembly: options.assembly,
      tools,
      runId: startedRunId,
      now,
      signal: controller.signal,
      sink: (event) => publishClientEvent(key, event),
    })
    runsInFlight.add(run)
    void run
      .catch((error: unknown) => {
        // Nowhere left to report this to — the stream and `GET /runs/:id` are
        // how a caller learns what happened after the `202`.
        console.error('runTurn failed', error)
      })
      .finally(() => {
        runsInFlight.delete(run)
        // Only remove our own controller — a later request for the same run
        // may have registered a newer one that must stay.
        if (abortControllers.get(startedRunId) === controller) {
          abortControllers.delete(startedRunId)
        }
      })

    writeJson(res, 202, { runId: startedRunId, head: asked.head, seq: asked.seq })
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

    const conversation = await pool.get(scope)
    const context: CommandContext = {
      traceId: traceId(`trace_${ulid()}`),
      initiator: 'user',
      principal,
    }
    // A run that is executing right now can't take a tool result — a paused
    // run has no live controller (its promise settled when it paused), so a
    // controller here means the run is mid-flight. Registering ours anyway
    // would clobber the live run's, breaking cancel for it.
    if (abortControllers.has(targetRunId)) {
      writeJson(res, 409, { error: 'already-running' })
      return
    }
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
      assembly: options.assembly,
      tools,
      runId: targetRunId,
      toolCallId: answeredCallId,
      result,
      now,
      signal: controller.signal,
      sink: (event) => publishClientEvent(key, event),
    })
    runsInFlight.add(run)
    void run
      .catch((error: unknown) => {
        console.error('resumeTurn failed', error)
      })
      .finally(() => {
        runsInFlight.delete(run)
        if (abortControllers.get(targetRunId) === controller) {
          abortControllers.delete(targetRunId)
        }
      })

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
        options.driver,
        conversationStream,
        parseSeq(params.get('sinceConversationSeq')) + 1,
        forward,
        {
          pollIntervalMs,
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
        tailStream(options.driver, runStream, parseSeq(params.get('sinceRunSeq')) + 1, forward, {
          pollIntervalMs,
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
      for (const controller of abortControllers.values()) controller.abort()
      // Let aborted runs finish writing their cancellation events before the
      // writers underneath them are closed.
      await Promise.allSettled(runsInFlight)
      await pool.closeAll()
    },
  }
}
