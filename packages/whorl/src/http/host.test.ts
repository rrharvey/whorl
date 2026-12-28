import { createServer } from 'node:http'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import {
  BRANCH_CREATED,
  CONVERSATION_DELETION_MARKED,
  destroyMarkedConversation,
  findMarkedConversations,
  MESSAGE_APPENDED,
  openConversation,
  type ConversationWriter,
  type ToolCall,
} from '../conversation/index.js'
import {
  conversationId as toConversationId,
  principalId,
  runId as toRunId,
  tenantId as toTenantId,
  toolCallId,
  traceId,
} from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import {
  inlineText,
  readStream,
  type ModelAdapter,
  type ModelResponse,
  type ProposalHook,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { proposalHookRegistry } from '../run/hook.js'
import {
  toolRegistry,
  type ToolContext,
  type ToolDeclaration,
  type ToolHandler,
  type ToolResult,
} from '../tools/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createHttpHost,
  DEFAULT_MAX_BODY_BYTES,
  type HttpHost,
  type HttpHostOptions,
} from './host.js'
import { RunBus, type DeltaBus } from './run-bus.js'
import type { UploadedFile } from '../client/index.js'
import { IdentityRejectedError, type IdentityResolver } from './identity.js'

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const NOW = 1_770_000_000_000

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({ model: input.model, blocks: input.blocks.length }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      modelSettings: input.modelSettings,
    }
  },
}

interface ScriptStep {
  readonly text?: string
  readonly toolCalls?: readonly ToolCall[]
}

/** A minimal scripted adapter, local to this file — `packages/run`'s own fake is not public surface. */
function scriptedAdapter(steps: readonly ScriptStep[]): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    send(_request, options): Promise<ModelResponse> {
      const current = steps[Math.min(step, steps.length - 1)] ?? {}
      step += 1
      const text = current.text ?? ''
      if (text.length > 0) options.onDelta?.({ kind: 'output', text })
      return Promise.resolve({
        parts: text.length === 0 ? [] : [inlineText(text, ['model-output'])],
        deltaCount: text.length === 0 ? 0 : 1,
        ...(current.toolCalls === undefined ? {} : { toolCalls: current.toolCalls }),
        stopReason: current.toolCalls === undefined ? 'end' : 'tool-use',
        usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
      })
    },
  }
}

/**
 * Never resolves on its own — only settles (as a cancellation) once `signal`
 * aborts. A signal that aborted before the call settles it at once, the way a
 * real provider's `fetch` does. Through the in-process `fetch` handler a
 * cancel can land before the run reaches the adapter.
 */
function hangingAdapter(): ModelAdapter {
  return {
    providerId: 'fake',
    send(_request, options): Promise<ModelResponse> {
      return new Promise((_resolve, reject) => {
        const cancelled = (): void => {
          reject(
            new ModelStreamError(
              'cancelled',
              'aborted',
              { parts: [], deltaCount: 0 },
              { retriable: false },
            ),
          )
        }
        if (options.signal?.aborted === true) {
          cancelled()
          return
        }
        options.signal?.addEventListener('abort', cancelled, { once: true })
      })
    },
  }
}

/** Emits one delta immediately, then resolves after `ms` — long enough for a caller to connect an SSE stream while the run is still in flight. */
function delayedAdapter(ms: number, text: string): ModelAdapter {
  return {
    providerId: 'fake',
    send(_request, options): Promise<ModelResponse> {
      options.onDelta?.({ kind: 'output', text })
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve({
            parts: [inlineText(text, ['model-output'])],
            deltaCount: 1,
            stopReason: 'end',
            usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
          })
        }, ms)
      })
    },
  }
}

/** Requests the approve tool on the first call, then hangs — so a resumed run stays in flight until cancelled. */
function pauseThenHangAdapter(): ModelAdapter {
  let calls = 0
  const hang = hangingAdapter()
  return {
    providerId: 'fake',
    send(request, options): Promise<ModelResponse> {
      calls += 1
      if (calls === 1) {
        return Promise.resolve({
          parts: [],
          deltaCount: 0,
          toolCalls: [APPROVE_CALL],
          stopReason: 'tool-use',
          usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
        })
      }
      return hang.send(request, options)
    },
  }
}

const APPROVE_CALL = {
  toolCallId: toolCallId('call_approve'),
  name: 'approve',
  arguments: inlineText('{}', ['tool-io'], 'application/json'),
}

const CLIENT_TOOL: ToolDeclaration = {
  name: 'approve',
  description: 'Waits for a human to click a button',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: false,
  clientSide: true,
}

/**
 * Reads the caller's identity from two test-only headers, defaulting to tenant
 * `t1` and principal `usr_1`. A real host verifies a token here. These tests
 * cover what the host does with an identity once it has one, so they let each
 * request say which tenant it is. An `x-reject` header makes the resolver
 * refuse the request with that status.
 */
const headerIdentity: IdentityResolver = ({ headers }) => {
  const reject = headers.get('x-reject')
  if (reject === '401') throw new IdentityRejectedError(401)
  if (reject === '403') throw new IdentityRejectedError(403)
  return {
    tenantId: headers.get('x-tenant') ?? 't1',
    principal: headers.get('x-principal') ?? 'usr_1',
  }
}

let conversationCounter = 0
function freshConversationId(): string {
  conversationCounter += 1
  return `conv_${conversationCounter}`
}

/**
 * Which of the host's two handlers the tests in a block talk to.
 *
 * `node` serves `requestListener` on a real socket. `fetch` calls the
 * `fetch` handler in this process: a stand-in for the global `fetch` sends
 * every request for a `fetch`-mode origin straight to `host.fetch`, the way
 * Bun or a Worker would call it, with no socket and no Node code between.
 * The test bodies are the same either way, so every route test checks both.
 */
type HandlerKind = 'node' | 'fetch'
let handlerKind: HandlerKind = 'node'

const inProcessHosts = new Map<string, (request: Request) => Promise<Response>>()
const realFetch = globalThis.fetch.bind(globalThis)
let inProcessCounter = 0

/**
 * A request header that only this file reads. A request carrying it goes out
 * with no `Whorl-Protocol` header at all, so a test can check the refusal for
 * a client that names no version.
 */
const OMIT_PROTOCOL = 'x-test-omit-protocol'

function routedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  // Every real client names the protocol version on every request, so a test
  // request does too unless it names one itself or asks for none.
  if (request.headers.has(OMIT_PROTOCOL)) {
    request.headers.delete(OMIT_PROTOCOL)
  } else if (!request.headers.has(CLIENT_PROTOCOL_HEADER)) {
    request.headers.set(CLIENT_PROTOCOL_HEADER, String(CLIENT_PROTOCOL_VERSION))
  }
  const handler = inProcessHosts.get(new URL(request.url).origin)
  return handler === undefined ? realFetch(request) : handler(request)
}

beforeAll(() => {
  vi.stubGlobal('fetch', routedFetch)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

/** Runs `body` once per handler, so every test in it covers both. */
function describeBothHandlers(name: string, body: () => void): void {
  for (const kind of ['node', 'fetch'] as const) {
    describe(`${name} (${kind} handler)`, () => {
      beforeEach(() => {
        handlerKind = kind
      })
      body()
    })
  }
}

/** Serves `host` through the current block's handler, and returns where to reach it. */
async function serve(host: HttpHost): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  if (handlerKind === 'fetch') {
    inProcessCounter += 1
    const origin = `http://in-process-${inProcessCounter}.test`
    inProcessHosts.set(origin, host.fetch)
    return {
      baseUrl: origin,
      close: () => {
        inProcessHosts.delete(origin)
        return Promise.resolve()
      },
    }
  }
  const server = createServer(host.requestListener)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    // A fetch client keeps its socket open for 4 seconds after a response, and
    // server.close() waits for it. Closing the sockets first ends the test at once.
    close: () => {
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** Sends a cancel that names the run's conversation, the way the browser client does. */
function cancelRun(
  baseUrl: string,
  runId: string,
  convo: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}/runs/${runId}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ conversationId: convo }),
  })
}

/** Starts a run whose model asks for the approve tool, and waits until it pauses. */
async function pausedRun(baseUrl: string, convo: string): Promise<string> {
  const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'please approve', expectedHeadNodeId: null }),
  })
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { runId } = (await res.json()) as { runId: string }
  await waitFor(async () => {
    const state = await fetchRunState(baseUrl, runId, 't1', convo)
    return state.pausedToolCallId === APPROVE_CALL.toolCallId
  })
  return runId
}

const opened: { close: () => Promise<void>; host: HttpHost; driver: StorageDriver }[] = []

interface SetupExtras {
  /** Leave `pollIntervalMs` unset, so the hub runs its production backstop schedule. */
  readonly defaultIntervals?: boolean
  /** Wraps the SQLite driver before the host sees it — e.g. to count reads. */
  readonly wrapDriver?: (inner: StorageDriver) => StorageDriver
}

async function setup(
  over: Partial<HttpHostOptions> = {},
  extras: SetupExtras = {},
): Promise<{ baseUrl: string; driver: StorageDriver }> {
  const inner = new SqliteDriver({ path: ':memory:' })
  const driver = extras.wrapDriver === undefined ? inner : extras.wrapDriver(inner)
  const host = createHttpHost({
    driver,
    identity: headerIdentity,
    secretHashKey: SECRET_HASH_KEY,
    renderer: jsonRenderer,
    adapter: scriptedAdapter([{ text: 'hi there' }]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => NOW,
    ...(extras.defaultIntervals === true ? {} : { pollIntervalMs: 15 }),
    ...over,
  })
  const served = await serve(host)
  opened.push({ close: served.close, host, driver: inner })
  return { baseUrl: served.baseUrl, driver }
}

/** Counts `read` calls per stream kind while delegating everything to the real driver. */
function countReads(): {
  counts: { conversation: number; run: number }
  wrap: (inner: StorageDriver) => StorageDriver
} {
  const counts = { conversation: 0, run: 0 }
  return {
    counts,
    wrap: (inner) => ({
      open: (stream, options) => inner.open(stream, options),
      read: (stream, fromSeq, limit) => {
        counts[stream.scope] += 1
        return inner.read(stream, fromSeq, limit)
      },
      listStreams: (scope) => inner.listStreams(scope),
      listConversations: (query) => inner.listConversations(query),
      listTenants: () => inner.listTenants(),
      loadCheckpoint: (reader, stream) => inner.loadCheckpoint(reader, stream),
      saveCheckpoint: (reader, stream, seq) => inner.saveCheckpoint(reader, stream, seq),
      listCheckpoints: (stream) => inner.listCheckpoints(stream),
      putBlob: (scope, blob) => inner.putBlob(scope, blob),
      readBlob: (scope, uri) => inner.readBlob(scope, uri),
      destroyConversation: (scope, verified) => inner.destroyConversation(scope, verified),
      close: () => inner.close(),
    }),
  }
}

afterEach(async () => {
  const closing = opened.splice(0)
  await Promise.all(
    closing.map(async ({ close, host, driver }) => {
      await host.close()
      await driver.close()
      await close()
    }),
  )
})

interface SseEvent {
  readonly event: string
  readonly id?: string
  readonly data: unknown
}

function parseFrame(raw: string): SseEvent {
  let event = 'message'
  let id: string | undefined
  const dataLines: string[] = []
  for (const line of raw.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice('event: '.length)
    else if (line.startsWith('id: ')) id = line.slice('id: '.length)
    else if (line.startsWith('data: ')) dataLines.push(line.slice('data: '.length))
  }
  return { event, ...(id === undefined ? {} : { id }), data: JSON.parse(dataLines.join('\n')) }
}

async function readWithTimeout<T>(reader: { read(): Promise<T> }, ms: number): Promise<T> {
  return await Promise.race([
    reader.read(),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('SSE read timed out')), ms)
    }),
  ])
}

interface SseCollector {
  collectUntil(
    until: (events: readonly SseEvent[]) => boolean,
    perReadTimeoutMs?: number,
  ): Promise<SseEvent[]>
  close(): Promise<void>
}

/** Reads SSE frames off `response.body` on demand, keeping the connection open until `close`. */
function sseCollector(response: Response): SseCollector {
  const body = response.body
  if (body === null) throw new Error('expected a streaming body')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const events: SseEvent[] = []
  return {
    async collectUntil(until, perReadTimeoutMs = 2000) {
      while (!until(events)) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- reading a live stream, one chunk at a time
        const { value, done } = await readWithTimeout(reader, perReadTimeoutMs)
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1 && !until(events)) {
          events.push(parseFrame(buffer.slice(0, boundary)))
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')
        }
      }
      return events
    },
    async close() {
      await reader.cancel()
    },
  }
}

/** Reads SSE frames until `until` says stop or a read stalls, then closes the connection. */
async function collectSseUntil(
  response: Response,
  until: (events: readonly SseEvent[]) => boolean,
  perReadTimeoutMs = 2000,
): Promise<SseEvent[]> {
  const collector = sseCollector(response)
  try {
    return await collector.collectUntil(until, perReadTimeoutMs)
  } finally {
    await collector.close()
  }
}

function hasEvent(events: readonly SseEvent[], type: string): boolean {
  return events.some((event) => event.event === type)
}

/** True once both halves of the exchange — user and assistant message — have arrived. */
function bothMessages(seen: readonly SseEvent[]): boolean {
  return seen.filter((event) => event.event === 'message.appended').length >= 2
}

/** True once the conversation stream carries the run's finished marker. */
function sawFinishedMarker(seen: readonly SseEvent[]): boolean {
  return seen.some((event) => {
    if (event.event !== 'run.status.changed') return false
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = (event.data as { payload?: { status?: string } }).payload
    return payload?.status === 'finished'
  })
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<void> {
  const deadline = NOW_MS() + timeoutMs
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling by design
    if (await check()) return
    if (NOW_MS() > deadline) throw new Error('timed out waiting for condition')
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling by design
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

// `Date.now()` — this is real wall-clock test-harness polling, not `now()` fed into the host.
function NOW_MS(): number {
  return Date.now()
}

interface RunStateBody {
  readonly runId: string
  readonly finished: boolean
  readonly pausedToolCallId: string | null
  readonly waitingFor?: 'result' | 'approval' | null
}

async function fetchRunState(
  baseUrl: string,
  runId: string,
  tenantId: string,
  conversationId: string,
): Promise<RunStateBody> {
  const res = await fetch(`${baseUrl}/runs/${runId}?conversationId=${conversationId}`, {
    headers: { 'x-tenant': tenantId },
  })
  expect(res.status).toBe(200)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await res.json()) as RunStateBody
}

describeBothHandlers('createHttpHost', () => {
  it('sends a message, gets a 202, and the SSE stream shows the exchange', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const sent = (await sendRes.json()) as { runId: string; head: string; seq: number }
    expect(sent.runId).toBeTypeOf('string')

    const streamRes = await fetch(`${baseUrl}/conversations/${convo}/stream?runId=${sent.runId}`)
    expect(streamRes.status).toBe(200)

    // Until the run's end, and not just catch-up. The stream can connect while
    // the turn is still going, and catch-up then covers only what was written.
    const events = await collectSseUntil(
      streamRes,
      (seen) => hasEvent(seen, 'caught-up') && hasEvent(seen, 'run.completed'),
    )

    const messageEvents = events.filter((event) => event.event === 'message.appended')
    expect(messageEvents).toHaveLength(2)
  })

  it('adopts an inbound traceparent, so one trace covers the message and the run', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    const inbound = '4bf92f3577b34da6a3ce929d0e0e4736'

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        traceparent: `00-${inbound}-00f067aa0ba902b7-01`,
      },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const sent = (await sendRes.json()) as { runId: string }
    await waitFor(async () => (await fetchRunState(baseUrl, sent.runId, 't1', convo)).finished)

    const scope = { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) }
    const conversation = await readStream(driver, { scope: 'conversation', ...scope })
    const run = await readStream(driver, { scope: 'run', ...scope, runId: toRunId(sent.runId) })

    // Both streams, because a trace that stops at the message the caller sent
    // would not join anything to what the run then did.
    expect(conversation.length).toBeGreaterThan(0)
    expect(run.length).toBeGreaterThan(0)
    for (const event of [...conversation, ...run]) {
      expect(event.traceId).toBe(inbound)
    }
  })

  it('mints its own trace id when the caller sends no traceparent', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)

    const scope = { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) }
    const events = await readStream(driver, { scope: 'conversation', ...scope })
    expect(events[0]?.traceId).toMatch(/^trace_/)
  })

  it('rejects a second message that still claims an empty conversation with a 409', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const send = (): Promise<Response> =>
      fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'hi',
          expectedHeadNodeId: null,
        }),
      })

    const first = await send()
    expect(first.status).toBe(202)

    const second = await send()
    expect(second.status).toBe(409)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await second.json()) as { error: string; actualHead: string | null }
    expect(body.error).toBe('stale-head')
    expect(body.actualHead).not.toBeNull()
  })

  it('answers 410 for a deleted conversation, marked or already destroyed', async () => {
    // 410 rather than the 409 a stale head gets: a stale head is a race the
    // caller wins by retrying, and this is not. The same answer either way,
    // because the two fail in different places — a marked conversation fails
    // at the command, a destroyed one at the open, where there is only a
    // tombstone left to fold.
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    const scope = { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) }
    const send = (): Promise<Response> =>
      fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'hi',
          expectedHeadNodeId: null,
        }),
      })

    const writer = await openConversation(driver, scope, { secretHashKey: SECRET_HASH_KEY })
    await writer.markDeleted({
      traceId: traceId('trace_delete'),
      initiator: 'user',
      principal: principalId('usr_1'),
      reason: 'user-request',
    })
    await writer.close()

    const marked = await send()
    expect(marked.status).toBe(410)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await marked.json()) as { error: string }).toStrictEqual({ error: 'deleted' })

    expect(await destroyMarkedConversation({ driver, register: [], scope })).toStrictEqual({
      destroyed: true,
    })
    expect((await send()).status).toBe(410)
  })

  it('answers 410 on tool-result for a destroyed conversation this host never opened', async () => {
    // The route has nothing of its own to write, so it cannot learn about a
    // mark the way the messages route does — it hands everything to
    // `resumeTurn` and answers 202, and the failure surfaces on the run. The
    // one thing it does synchronously is get the writer, and that is where a
    // conversation already destroyed fails, with only a tombstone to open.
    // This used to come back as an unhandled 500.
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    const scope = { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) }

    // Destroyed without the host ever touching it, so nothing is cached and the
    // request really does reach an open.
    const writer = await openConversation(driver, scope, { secretHashKey: SECRET_HASH_KEY })
    await writer.markDeleted({
      traceId: traceId('trace_delete'),
      initiator: 'user',
      principal: principalId('usr_1'),
      reason: 'user-request',
    })
    await writer.close()
    expect(await destroyMarkedConversation({ driver, register: [], scope })).toStrictEqual({
      destroyed: true,
    })

    const resumeRes = await fetch(`${baseUrl}/runs/run_x/tool-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: 'call_x',
        result: { content: 'yes' },
      }),
    })
    expect(resumeRes.status).toBe(410)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await resumeRes.json()) as { error: string }).toStrictEqual({ error: 'deleted' })
  })

  it('suspends on a client-side tool and resumes once the client answers', async () => {
    const { baseUrl } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'please approve',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    await waitFor(async () => {
      const state = await fetchRunState(baseUrl, runId, 't1', convo)
      return state.pausedToolCallId === APPROVE_CALL.toolCallId
    })

    const resumeRes = await fetch(`${baseUrl}/runs/${runId}/tool-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: APPROVE_CALL.toolCallId,
        result: { content: 'yes' },
      }),
    })
    expect(resumeRes.status).toBe(202)

    await waitFor(async () => {
      const state = await fetchRunState(baseUrl, runId, 't1', convo)
      return state.finished
    })
  })

  it('pauses for approval and runs the call once a person says yes', async () => {
    const runs: unknown[] = []
    const approve: ToolHandler = {
      declaration: { ...CLIENT_TOOL, clientSide: false },
      needsApproval: true,
      run: (args) => {
        runs.push(args)
        return { content: 'done' }
      },
    }
    const { baseUrl } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'all done' }]),
      tools: toolRegistry([approve]),
    })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'please do it', expectedHeadNodeId: null }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    await waitFor(async () => {
      const state = await fetchRunState(baseUrl, runId, 't1', convo)
      return state.waitingFor === 'approval'
    })
    expect(runs).toHaveLength(0)

    const bad = await fetch(`${baseUrl}/runs/${runId}/tool-decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: APPROVE_CALL.toolCallId,
        decision: { approved: 'yes' },
      }),
    })
    expect(bad.status).toBe(400)

    const decided = await fetch(`${baseUrl}/runs/${runId}/tool-decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: APPROVE_CALL.toolCallId,
        decision: { approved: true },
      }),
    })
    expect(decided.status).toBe(202)

    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
    expect(runs).toStrictEqual([{}])
  })

  it('rejects a duplicate tool-result with 409 and cancel still reaches the live run', async () => {
    const { baseUrl } = await setup({
      adapter: pauseThenHangAdapter(),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'please approve',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    await waitFor(async () => {
      const state = await fetchRunState(baseUrl, runId, 't1', convo)
      return state.pausedToolCallId === APPROVE_CALL.toolCallId
    })

    const resume = (): Promise<Response> =>
      fetch(`${baseUrl}/runs/${runId}/tool-result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: convo,
          toolCallId: APPROVE_CALL.toolCallId,
          result: { content: 'yes' },
        }),
      })

    const first = await resume()
    expect(first.status).toBe(202)

    // The resumed run is now hanging in the adapter. A duplicate must not
    // register a second controller over the live run's.
    const second = await resume()
    expect(second.status).toBe(409)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await second.json()) as { error: string }
    expect(body.error).toBe('already-running')

    // The bug this guards against: the duplicate's controller clobbering the
    // live one, leaving cancel aborting the wrong run (or nothing).
    const cancelRes = await fetch(`${baseUrl}/runs/${runId}/cancel`, { method: 'POST' })
    expect(cancelRes.status).toBe(202)

    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  })

  it('a reconnect with sinceConversationSeq skips already-seen conversation events', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    // Let the turn finish before either stream connects, so both see a
    // stable, fully-written history rather than racing the run.
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)

    const fullRes = await fetch(`${baseUrl}/conversations/${convo}/stream`)
    const full = await collectSseUntil(fullRes, (seen) => hasEvent(seen, 'caught-up'))
    const fullMessages = full.filter((event) => event.event === 'message.appended')
    expect(fullMessages).toHaveLength(2)

    const resumedRes = await fetch(
      `${baseUrl}/conversations/${convo}/stream?sinceConversationSeq=1`,
    )
    const resumed = await collectSseUntil(resumedRes, (seen) => hasEvent(seen, 'caught-up'))
    const resumedMessages = resumed.filter((event) => event.event === 'message.appended')
    expect(resumedMessages).toHaveLength(1)
  })

  it('cancel aborts an in-flight run', async () => {
    const { baseUrl } = await setup({ adapter: hangingAdapter() })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    const cancelRes = await fetch(`${baseUrl}/runs/${runId}/cancel`, { method: 'POST' })
    expect(cancelRes.status).toBe(202)

    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  })

  it('cancelling a run that is not in flight is a 404', async () => {
    const { baseUrl } = await setup()
    const res = await fetch(`${baseUrl}/runs/run_never_started/cancel`, { method: 'POST' })
    expect(res.status).toBe(404)
    // Naming a conversation that has no such run answers the same.
    expect((await cancelRun(baseUrl, 'run_never_started', 'conv_none')).status).toBe(404)
  })

  it('cancels a run paused on a tool call, and the conversation takes the next message', async () => {
    const { baseUrl, driver } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'on we go' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()
    const runId = await pausedRun(baseUrl, convo)

    // A caller that names no conversation gets the answer it always got,
    // because the host cannot tell where a paused run's log is.
    const unnamed = await fetch(`${baseUrl}/runs/${runId}/cancel`, { method: 'POST' })
    expect(unnamed.status).toBe(404)
    // Another tenant finds nothing under its own conversation of that name.
    expect((await cancelRun(baseUrl, runId, convo, { 'x-tenant': 't2' })).status).toBe(404)
    expect((await fetchRunState(baseUrl, runId, 't1', convo)).finished).toBe(false)

    const res = await cancelRun(baseUrl, runId, convo)
    expect(res.status).toBe(202)
    // The run has ended by the time the route answers.
    expect((await fetchRunState(baseUrl, runId, 't1', convo)).finished).toBe(true)
    expect((await cancelRun(baseUrl, runId, convo)).status).toBe(404)

    const nodes = (await conversationEvents(driver, convo)).filter(
      (event) => event.type === 'message.appended',
    )
    const tool = nodes.at(-1)?.payload
    expect(tool).toMatchObject({ role: 'tool', isError: true })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const head = (tool as { nodeId: string }).nodeId
    const next = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'something else', expectedHeadNodeId: head }),
    })
    expect(next.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId: nextRun } = (await next.json()) as { runId: string }
    await waitFor(async () => (await fetchRunState(baseUrl, nextRun, 't1', convo)).finished)
  })

  it('stops a run that reaches its pause after the cancel, and lets no answer in', async () => {
    // The first tool ignores its signal, so the abort cannot keep the run from
    // going on to the call that pauses it.
    const released = Promise.withResolvers<ToolResult>()
    const started = Promise.withResolvers<void>()
    const slow: ToolHandler = {
      declaration: { ...CLIENT_TOOL, name: 'slow', clientSide: false },
      run: () => {
        started.resolve()
        return released.promise
      },
    }
    const { baseUrl } = await setup({
      adapter: scriptedAdapter([
        {
          toolCalls: [
            { ...APPROVE_CALL, toolCallId: toolCallId('call_slow'), name: 'slow' },
            APPROVE_CALL,
          ],
        },
        { text: 'should not get here' },
      ]),
      tools: toolRegistry([slow]),
      assembly: { budgetLimit: 100_000, tools: [slow.declaration, CLIENT_TOOL] },
    })
    const convo = freshConversationId()
    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'go', expectedHeadNodeId: null }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }
    await started.promise

    expect((await cancelRun(baseUrl, runId, convo)).status).toBe(202)
    released.resolve({ content: 'done' })
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  })

  it('leaves a paused run paused when the host shuts down', async () => {
    const inner = new SqliteDriver({ path: ':memory:' })
    const options: HttpHostOptions = {
      driver: inner,
      identity: headerIdentity,
      secretHashKey: SECRET_HASH_KEY,
      renderer: jsonRenderer,
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
      now: () => NOW,
      pollIntervalMs: 15,
    }
    const convo = freshConversationId()
    const first = createHttpHost(options)
    const firstServed = await serve(first)
    const runId = await pausedRun(firstServed.baseUrl, convo)
    await firstServed.close()
    await first.close()

    // A second process finds the pause on the log, and can stop it.
    const second = createHttpHost(options)
    const served = await serve(second)
    opened.push({ close: served.close, host: second, driver: inner })
    const state = await fetchRunState(served.baseUrl, runId, 't1', convo)
    expect(state).toMatchObject({ finished: false, pausedToolCallId: APPROVE_CALL.toolCallId })
    expect((await cancelRun(served.baseUrl, runId, convo)).status).toBe(202)
    expect((await fetchRunState(served.baseUrl, runId, 't1', convo)).finished).toBe(true)
  })

  it('settles a cancel and an answer sent together one way or the other', async () => {
    const { baseUrl } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()
    const runId = await pausedRun(baseUrl, convo)
    const [cancelled, answered] = await Promise.all([
      cancelRun(baseUrl, runId, convo),
      fetch(`${baseUrl}/runs/${runId}/tool-result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          conversationId: convo,
          toolCallId: APPROVE_CALL.toolCallId,
          result: { content: 'yes' },
        }),
      }),
    ])
    // The answer may also win outright and finish first, and the cancel then
    // finds nothing to stop.
    expect([202, 404]).toContain(cancelled.status)
    expect([202, 409]).toContain(answered.status)
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  })

  it('refuses a cancel whose body it cannot read', async () => {
    const { baseUrl } = await setup()
    for (const body of ['{', '[]', '{"conversationId":7}']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time
      const res = await fetch(`${baseUrl}/runs/run_1/cancel`, { method: 'POST', body })
      expect(res.status).toBe(400)
    }
  })

  it('answers 410 to a cancel in a deleted conversation', async () => {
    const { baseUrl } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()
    const runId = await pausedRun(baseUrl, convo)
    const marked = await fetch(`${baseUrl}/conversations/${convo}/deletion`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'user-request' }),
    })
    expect(marked.status).toBe(200)
    expect((await cancelRun(baseUrl, runId, convo)).status).toBe(410)
  })

  it('an unknown route is a 404', async () => {
    const { baseUrl } = await setup()
    const res = await fetch(`${baseUrl}/nope`)
    expect(res.status).toBe(404)
  })

  it('sends no CORS headers by default, so only same-origin pages can call it', async () => {
    const { baseUrl } = await setup()
    const preflight = await fetch(`${baseUrl}/conversations/${freshConversationId()}/messages`, {
      method: 'OPTIONS',
      headers: { origin: 'https://elsewhere.example' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
    expect(preflight.headers.get('access-control-allow-headers')).toBeNull()
  })

  it("lets any origin in with allowedOrigins '*', on success and error responses", async () => {
    const { baseUrl } = await setup({ allowedOrigins: '*' })
    const convo = freshConversationId()
    const origin = { origin: 'https://elsewhere.example' }

    const preflight = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'OPTIONS',
      headers: origin,
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()

    const send = (): Promise<Response> =>
      fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { ...origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'hi',
          expectedHeadNodeId: null,
        }),
      })

    const first = await send()
    expect(first.status).toBe(202)
    expect(first.headers.get('access-control-allow-origin')).toBe('*')

    // The 409 is built on another path. A fix that only touched the happy
    // path would fail this half.
    const second = await send()
    expect(second.status).toBe(409)
    expect(second.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('names a listed origin back and allows credentials for it', async () => {
    const { baseUrl } = await setup({ allowedOrigins: ['https://App.example.com/'] })
    const preflight = await fetch(`${baseUrl}/conversations/${freshConversationId()}/messages`, {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.com' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://app.example.com')
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true')
    expect(preflight.headers.get('vary')).toBe('Origin')

    const missing = await fetch(`${baseUrl}/nope`, {
      headers: { origin: 'https://app.example.com' },
    })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('access-control-allow-origin')).toBe('https://app.example.com')
  })

  it('leaves an unlisted origin without CORS headers, so the browser refuses it', async () => {
    const { baseUrl } = await setup({ allowedOrigins: ['https://app.example.com'] })
    const preflight = await fetch(`${baseUrl}/conversations/${freshConversationId()}/messages`, {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example.com.evil.example' },
    })
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull()
    expect(preflight.headers.get('access-control-allow-credentials')).toBeNull()
    expect(preflight.headers.get('vary')).toBe('Origin')
  })

  it.each([
    'app.example.com',
    'https://app.example.com/chat',
    'https://app.example.com?x=1',
    'file:///tmp/page.html',
    '*',
  ])('refuses %s in allowedOrigins when the host is created', async (entry) => {
    await expect(setup({ allowedOrigins: [entry] })).rejects.toThrow(TypeError)
  })

  it('never delivers a durable event twice over one SSE connection', async () => {
    const { baseUrl } = await setup({ adapter: delayedAdapter(150, 'hi there') })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    // Connect while the run is still in flight, so a live bus delivery and
    // the log tail's next poll both get a chance at the same durable events.
    const streamRes = await fetch(`${baseUrl}/conversations/${convo}/stream?runId=${runId}`)
    const events = await collectSseUntil(streamRes, (seen) => hasEvent(seen, 'run.completed'))

    const counts = new Map<string, number>()
    for (const event of events) {
      if (event.id === undefined) continue
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const id = (event.data as { id: string }).id
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    expect(counts.size).toBeGreaterThan(0)
    for (const [id, count] of counts) expect(count, `event ${id} delivered ${count} times`).toBe(1)
  })

  it('answers 500 and writes nothing when the resolver returns an email as the principal', async () => {
    // The caller sent nothing wrong, so this is not a 400. The resolver handed
    // back an identity no permanent record may carry, which is the host's bug.
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-principal': 'a@b' },
      body: JSON.stringify({ text: 'hi', expectedHeadNodeId: null }),
    })
    expect(sendRes.status).toBe(500)
    expect(await conversationEvents(driver, convo)).toHaveLength(0)
  })

  it('GET /runs/:id for a run that never existed is a 404, not a 200', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const res = await fetch(`${baseUrl}/runs/run_never_started?conversationId=${convo}`)
    expect(res.status).toBe(404)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await res.json()) as { error: string }
    expect(body.error).toBe('no-such-run')
  })

  it('polling right after a 202 sees the in-flight run, not a 404', async () => {
    const { baseUrl } = await setup({ adapter: hangingAdapter() })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    const state = await fetchRunState(baseUrl, runId, 't1', convo)
    expect(state.finished).toBe(false)
  })

  it('two SSE connections on one conversation share one tail instead of polling twice', async () => {
    // The backstop is pushed out to 60s, so every read in this test is either
    // the hub's initial read, a catch-up, or poke-driven — never a poll tick.
    const counter = countReads()
    const { baseUrl } = await setup({ pollIntervalMs: 60_000 }, { wrapDriver: counter.wrap })
    const convo = freshConversationId()
    const streamUrl = `${baseUrl}/conversations/${convo}/stream`

    const first = await fetch(streamUrl)
    expect(first.status).toBe(200)
    // Each connection reads the conversation's first event once, to learn its
    // agent. The first subscriber also creates the shared entry, which does
    // one read.
    await waitFor(async () => counter.counts.conversation >= 2)
    const afterFirst = counter.counts.conversation

    const second = await fetch(streamUrl)
    expect(second.status).toBe(200)
    // The second subscriber joins the same entry: no new loop. Any read in
    // this window past its one look at the first event could only come from a
    // per-connection tail.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(counter.counts.conversation).toBe(afterFirst + 1)

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)

    const [firstEvents, secondEvents] = await Promise.all([
      collectSseUntil(first, bothMessages),
      collectSseUntil(second, bothMessages),
    ])
    expect(bothMessages(firstEvents)).toBe(true)
    expect(bothMessages(secondEvents)).toBe(true)

    // Delivering the whole turn to both viewers costs a handful of shared
    // reads (fold, assembly, one per flush poke) — not a count that scales
    // with how many connections are watching.
    expect(counter.counts.conversation - afterFirst).toBeLessThanOrEqual(12)
  })

  it('the writer poke delivers events at production intervals, backstop staying quiet', async () => {
    // No pollIntervalMs override: the hub runs its real schedule, where a
    // stream that has seen a poke waits at least 800ms between empty reads.
    // If the notifier were not threaded into the writers, the streams would
    // sit on the fast no-poke schedule and read again within ~300ms — the
    // idle window below is what tells those two worlds apart.
    const counter = countReads()
    const { baseUrl } = await setup(
      { adapter: delayedAdapter(250, 'slow reply') },
      { defaultIntervals: true, wrapDriver: counter.wrap },
    )
    const convo = freshConversationId()

    const convoTail = sseCollector(await fetch(`${baseUrl}/conversations/${convo}/stream`))
    try {
      const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: 'hello',
          expectedHeadNodeId: null,
        }),
      })
      expect(sendRes.status).toBe(202)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { runId } = (await sendRes.json()) as { runId: string }

      // Connect the run stream while the adapter is still mid-turn, so the
      // run entry also sees live flush pokes and earns the slow backstop.
      const runTail = sseCollector(
        await fetch(`${baseUrl}/conversations/${convo}/stream?runId=${runId}`),
      )
      try {
        await Promise.all([
          runTail.collectUntil((seen) => hasEvent(seen, 'run.completed')),
          convoTail.collectUntil(sawFinishedMarker),
        ])

        // Both connections stay open, so both stream entries stay alive.
        // On the earned slow schedule the next backstop read is >=800ms out;
        // a fast-schedule entry would have read at least once by now.
        const settled = counter.counts.conversation + counter.counts.run
        await new Promise((resolve) => setTimeout(resolve, 600))
        expect(counter.counts.conversation + counter.counts.run).toBe(settled)
      } finally {
        await runTail.close()
      }
    } finally {
      await convoTail.close()
    }
  })

  it('recovers with a clean 409 after another host fences its writer', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()

    // A second host over the same driver stands in for a second node behind
    // a load balancer. Closed by this test; the driver stays with afterEach.
    const hostB = createHttpHost({
      driver,
      identity: headerIdentity,
      secretHashKey: SECRET_HASH_KEY,
      renderer: jsonRenderer,
      adapter: scriptedAdapter([{ text: 'hi there' }]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      now: () => NOW,
      pollIntervalMs: 15,
    })
    const servedB = await serve(hostB)
    const baseUrlB = servedB.baseUrl

    try {
      const send = (base: string, expectedHeadNodeId: string | null): Promise<Response> =>
        fetch(`${base}/conversations/${convo}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: 'hi',
            expectedHeadNodeId,
          }),
        })

      // A full turn through host A first.
      const firstRes = await send(baseUrl, null)
      expect(firstRes.status).toBe(202)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const first = (await firstRes.json()) as { runId: string }
      await waitFor(async () => (await fetchRunState(baseUrl, first.runId, 't1', convo)).finished)

      // Host B opens the conversation — fencing A's pooled writer — and its
      // stale claim gets the ordinary 409 carrying the real head.
      const staleRes = await send(baseUrlB, null)
      expect(staleRes.status).toBe(409)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const stale = (await staleRes.json()) as { actualHead: string | null }
      const headAfterA = stale.actualHead
      expect(headAfterA).not.toBeNull()

      const acceptedRes = await send(baseUrlB, headAfterA)
      expect(acceptedRes.status).toBe(202)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const accepted = (await acceptedRes.json()) as { runId: string }
      await waitFor(
        async () => (await fetchRunState(baseUrlB, accepted.runId, 't1', convo)).finished,
      )

      // Host A's cached writer is fenced now. Without eviction this send
      // would 500 for this conversation forever; with it, A reopens, refolds,
      // and answers with the ordinary stale-head 409 carrying B's new head.
      const fencedRes = await send(baseUrl, headAfterA)
      expect(fencedRes.status).toBe(409)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const fenced = (await fencedRes.json()) as { error: string; actualHead: string | null }
      expect(fenced.error).toBe('stale-head')
      expect(fenced.actualHead).not.toBeNull()
      expect(fenced.actualHead).not.toBe(headAfterA)

      // And with the fresh head, host A accepts writes again.
      const recoveredRes = await send(baseUrl, fenced.actualHead)
      expect(recoveredRes.status).toBe(202)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const recovered = (await recoveredRes.json()) as { runId: string }
      await waitFor(
        async () => (await fetchRunState(baseUrl, recovered.runId, 't1', convo)).finished,
      )
    } finally {
      await hostB.close()
      await servedB.close()
    }
  })
})

/** Counts opens and handle closes per stream kind, delegating everything to the real driver. */
function countWriters(): {
  counts: { opened: number; closed: number }
  wrap: (inner: StorageDriver) => StorageDriver
} {
  const counts = { opened: 0, closed: 0 }
  return {
    counts,
    wrap: (inner) => ({
      async open(stream, options) {
        const openedStream = await inner.open(stream, options)
        if (stream.scope !== 'conversation') return openedStream
        counts.opened += 1
        return {
          tailSeq: openedStream.tailSeq,
          handle: {
            epoch: openedStream.handle.epoch,
            append: (records) => openedStream.handle.append(records),
            close: async () => {
              counts.closed += 1
              await openedStream.handle.close()
            },
          },
        }
      },
      read: (stream, fromSeq, limit) => inner.read(stream, fromSeq, limit),
      listStreams: (scope) => inner.listStreams(scope),
      listConversations: (query) => inner.listConversations(query),
      listTenants: () => inner.listTenants(),
      loadCheckpoint: (reader, stream) => inner.loadCheckpoint(reader, stream),
      saveCheckpoint: (reader, stream, seq) => inner.saveCheckpoint(reader, stream, seq),
      listCheckpoints: (stream) => inner.listCheckpoints(stream),
      putBlob: (scope, blob) => inner.putBlob(scope, blob),
      readBlob: (scope, uri) => inner.readBlob(scope, uri),
      destroyConversation: (scope, verified) => inner.destroyConversation(scope, verified),
      close: () => inner.close(),
    }),
  }
}

function postMessage(
  baseUrl: string,
  convo: string,
  text: string,
  expectedHeadNodeId: string | null,
): Promise<Response> {
  return fetch(`${baseUrl}/conversations/${convo}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, expectedHeadNodeId }),
  })
}

/** Sends a message and waits for the turn it starts to finish. */
async function sendAndSettle(
  baseUrl: string,
  convo: string,
  text: string,
  expectedHeadNodeId: string | null,
): Promise<void> {
  const res = await postMessage(baseUrl, convo, text, expectedHeadNodeId)
  expect(res.status).toBe(202)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const sent = (await res.json()) as { runId: string }
  await waitFor(async () => (await fetchRunState(baseUrl, sent.runId, 't1', convo)).finished)
}

/**
 * The conversation's current head, learned from the stale-head answer to a
 * deliberately wrong claim. A 409 starts no run, so this costs one fold — which
 * is the point when the writer it folds with was just reopened.
 */
async function currentHead(baseUrl: string, convo: string): Promise<string> {
  const res = await postMessage(baseUrl, convo, 'what is the head', null)
  expect(res.status).toBe(409)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const body = (await res.json()) as { error: string; actualHead: string | null }
  expect(body.error).toBe('stale-head')
  if (body.actualHead === null) throw new Error('expected a head on the stale-head answer')
  return body.actualHead
}

describeBothHandlers('closing conversation writers nothing is using', () => {
  it('closes an idle writer and reopens it for the next message', async () => {
    // The sweep semantics live in the pool's own tests, which have no timer in
    // them. What this covers is the wiring: the option reaches the pool, the
    // timer fires, and a conversation whose writer went away still works.
    const counter = countWriters()
    const { baseUrl } = await setup({ idleWriterSweepMs: 10 }, { wrapDriver: counter.wrap })
    const convo = freshConversationId()

    await sendAndSettle(baseUrl, convo, 'hello', null)
    expect(counter.counts.opened).toBe(1)

    // Polled rather than slept: the sweep needs two ticks with nobody holding
    // the writer, and how many milliseconds that takes is not the point.
    await waitFor(() => Promise.resolve(counter.counts.closed >= 1))

    // A reopened writer folds the conversation again, so it knows the head the
    // first turn left — and the message written against that head lands. That
    // is the real assertion here; a reopen that lost anything fails on one of
    // these two lines rather than in a count.
    const head = await currentHead(baseUrl, convo)
    await sendAndSettle(baseUrl, convo, 'again', head)
    expect(counter.counts.opened).toBe(2)
  })

  it('leaves the writer alone while a run is still using it', async () => {
    // The case the lease exists for, and the one the pool's own tests cannot
    // reach: sweeps ticking through a live turn. The adapter holds the turn
    // open for 300ms, so at least a dozen sweeps land while the run holds its
    // writer. Every one of them must find it in use and leave it.
    const counter = countWriters()
    const { baseUrl } = await setup(
      { idleWriterSweepMs: 10, adapter: delayedAdapter(300, 'slow reply') },
      { wrapDriver: counter.wrap },
    )
    const convo = freshConversationId()

    const res = await postMessage(baseUrl, convo, 'hello', null)
    expect(res.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const sent = (await res.json()) as { runId: string }

    // Well inside the turn. A slow machine only runs more sweeps here, and the
    // assertion is that none of them closed anything — so this cannot flake in
    // the direction of a false pass.
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(counter.counts.closed).toBe(0)

    // And the turn finishes, which is the fact the count stands in for: a
    // writer closed underneath it would leave the run unable to write its
    // answer once another request reopened the conversation.
    await waitFor(async () => (await fetchRunState(baseUrl, sent.runId, 't1', convo)).finished)
  })

  it('keeps the writer for the life of the process when no interval is set', async () => {
    const counter = countWriters()
    const { baseUrl } = await setup({}, { wrapDriver: counter.wrap })
    const convo = freshConversationId()

    await sendAndSettle(baseUrl, convo, 'hello', null)
    const head = await currentHead(baseUrl, convo)
    await sendAndSettle(baseUrl, convo, 'again', head)

    // One open, no closes: the default is exactly what every host had before
    // the option existed.
    expect(counter.counts).toStrictEqual({ opened: 1, closed: 0 })
  })
})

/** Posts one conversation command as the default test caller. */
function postCommand(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function conversationEvents(
  driver: StorageDriver,
  convo: string,
): Promise<readonly { type: string; payload: unknown }[]> {
  return readStream(driver, {
    scope: 'conversation',
    tenantId: toTenantId('t1'),
    conversationId: toConversationId(convo),
  })
}

/** The node ids of the messages on a conversation, oldest first. */
async function messageNodeIds(driver: StorageDriver, convo: string): Promise<string[]> {
  const events = await conversationEvents(driver, convo)
  return (
    events
      .filter((event) => event.type === MESSAGE_APPENDED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a `message.appended` payload is the node
      .map((event) => (event.payload as { nodeId: string }).nodeId)
  )
}

describeBothHandlers('a conversation another process writes to', () => {
  /** Opens the conversation the way a second process would, which takes it over from the host. */
  const openElsewhere = (driver: StorageDriver, convo: string): Promise<ConversationWriter> =>
    openConversation(
      driver,
      { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) },
      { secretHashKey: SECRET_HASH_KEY },
    )

  const elsewhere = {
    traceId: traceId('trace_elsewhere'),
    initiator: 'user' as const,
    principal: principalId('someone-else'),
  }

  const say = async (writer: ConversationWriter, text: string): Promise<string> => {
    const said = await writer.appendMessage({
      ...elsewhere,
      expectedHeadNodeId: writer.head,
      role: 'user',
      parts: [inlineText(text, ['user-content'])],
    })
    if (!said.ok) throw new Error(`expected the write to land, got ${said.reason}`)
    return said.head
  }

  it('takes the next message on the first try', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'one', null)

    const other = await openElsewhere(driver, convo)
    const head = await say(other, 'two')

    // `sendAndSettle` expects a 202, with no refusal before it.
    await sendAndSettle(baseUrl, convo, 'three', head)
    expect(await messageNodeIds(driver, convo)).toHaveLength(5)
  })

  it('names the real head when it refuses, and leaves the other writer working', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'one', null)

    const other = await openElsewhere(driver, convo)
    const head = await say(other, 'two')
    expect(await currentHead(baseUrl, convo)).toBe(head)

    // A refusal writes nothing, so it must not take the conversation over.
    const next = await say(other, 'three')
    expect(await currentHead(baseUrl, convo)).toBe(next)
  })

  it('moves to and branches from a message the other process wrote', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'one', null)

    const first = await openElsewhere(driver, convo)
    const older = await say(first, 'two')
    const newer = await say(first, 'three')
    const moved = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: newer,
      toNodeId: older,
    })
    expect(moved.status).toBe(200)

    const second = await openElsewhere(driver, convo)
    const last = await say(second, 'four')
    const branched = await postCommand(baseUrl, `/conversations/${convo}/branches`, {
      expectedHeadNodeId: last,
      fromNodeId: last,
      reason: 'fork',
      text: 'five',
    })
    expect(branched.status).toBe(200)

    const unknown = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: last,
      toNodeId: 'never-a-node',
    })
    expect(unknown.status).toBe(400)
  })

  /** Sends the answer the paused call waits for, and waits for the run to finish. */
  const answerAndSettle = async (baseUrl: string, convo: string, runId: string): Promise<void> => {
    const res = await postCommand(baseUrl, `/runs/${runId}/tool-result`, {
      conversationId: convo,
      toolCallId: APPROVE_CALL.toolCallId,
      result: { content: 'yes' },
    })
    expect(res.status).toBe(202)
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  }

  const pausing = { assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] } }

  it('carries a paused run on after the other process took the conversation over', async () => {
    const { baseUrl, driver } = await setup({
      ...pausing,
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'thanks' }]),
    })
    const convo = freshConversationId()
    const runId = await pausedRun(baseUrl, convo)

    // Archiving moves no head, so the answer still belongs where it was asked.
    const other = await openElsewhere(driver, convo)
    await other.archive(elsewhere)

    await answerAndSettle(baseUrl, convo, runId)
    // The question, the call, its answer and the reply, each once.
    expect(await messageNodeIds(driver, convo)).toHaveLength(4)
  })

  it('runs an approved call once after the other process took the conversation over', async () => {
    let runs = 0
    const approve: ToolHandler = {
      declaration: { ...CLIENT_TOOL, clientSide: false },
      needsApproval: true,
      run: () => {
        runs += 1
        return { content: 'done' }
      },
    }
    const { baseUrl, driver } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'all done' }]),
      tools: toolRegistry([approve]),
    })
    const convo = freshConversationId()
    const runId = await pausedRun(baseUrl, convo)
    await openElsewhere(driver, convo)

    const decided = await postCommand(baseUrl, `/runs/${runId}/tool-decision`, {
      conversationId: convo,
      toolCallId: APPROVE_CALL.toolCallId,
      decision: { approved: true },
    })
    expect(decided.status).toBe(202)
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
    expect(runs).toBe(1)
    expect(await messageNodeIds(driver, convo)).toHaveLength(4)
  })

  /** A first host with the conversation open, and a run that then paused in a second one. */
  const pausedElsewhere = async (): Promise<{
    baseUrl: string
    driver: StorageDriver
    convo: string
    runId: string
  }> => {
    const { baseUrl, driver } = await setup({
      ...pausing,
      adapter: scriptedAdapter([{ text: 'hello' }, { text: 'thanks' }]),
    })
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'one', null)

    const otherHost = createHttpHost({
      driver,
      identity: headerIdentity,
      secretHashKey: SECRET_HASH_KEY,
      renderer: jsonRenderer,
      ...pausing,
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      now: () => NOW,
      pollIntervalMs: 15,
    })
    const other = await serve(otherHost)
    try {
      const head = await currentHead(other.baseUrl, convo)
      const sent = await postMessage(other.baseUrl, convo, 'please approve', head)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { runId } = (await sent.json()) as { runId: string }
      await waitFor(
        async () =>
          (await fetchRunState(other.baseUrl, runId, 't1', convo)).pausedToolCallId ===
          APPROVE_CALL.toolCallId,
      )
      return { baseUrl, driver, convo, runId }
    } finally {
      await otherHost.close()
      await other.close()
    }
  }

  it('answers a run that paused in the other process', async () => {
    const { baseUrl, driver, convo, runId } = await pausedElsewhere()
    await answerAndSettle(baseUrl, convo, runId)
    expect(await messageNodeIds(driver, convo)).toHaveLength(6)
  })

  it('stops a run that paused in the other process', async () => {
    const { baseUrl, driver, convo, runId } = await pausedElsewhere()
    expect((await cancelRun(baseUrl, runId, convo)).status).toBe(202)
    // The waiting call is closed on the conversation too, not only on the run.
    expect(await messageNodeIds(driver, convo)).toHaveLength(5)
  })

  it('answers 410 once the other process deleted it', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'one', null)

    const other = await openElsewhere(driver, convo)
    const head = await say(other, 'two')
    await other.markDeleted({ ...elsewhere, reason: 'user-request' })

    expect((await postMessage(baseUrl, convo, 'three', head)).status).toBe(410)
  })
})

describeBothHandlers('the conversation commands that start no run', () => {
  it('cuts a branch at an older node and answers with the head it left', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)

    const nodes = await messageNodeIds(driver, convo)
    expect(nodes).toHaveLength(2)
    const head = await currentHead(baseUrl, convo)
    expect(head).toBe(nodes[1])

    const res = await postCommand(baseUrl, `/conversations/${convo}/branches`, {
      expectedHeadNodeId: head,
      fromNodeId: nodes[0],
      reason: 'edit',
      text: 'hello, differently',
    })
    expect(res.status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await res.json()) as { head: string; seq: number }
    expect(body.head).not.toBe(head)
    expect(body.seq).toBeGreaterThan(0)

    // Both halves of the fork are on the log, and the new message hangs off the
    // node the caller named rather than off the old head.
    const events = await conversationEvents(driver, convo)
    expect(events.find((event) => event.type === BRANCH_CREATED)?.payload).toMatchObject({
      fromNodeId: nodes[0],
      reason: 'edit',
    })
    const last = events.at(-1)
    expect(last?.type).toBe(MESSAGE_APPENDED)
    expect(last?.payload).toMatchObject({
      nodeId: body.head,
      parentNodeId: nodes[0],
      role: 'user',
    })
  })

  it('moves the head back to a node that already exists', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)

    const nodes = await messageNodeIds(driver, convo)
    const head = await currentHead(baseUrl, convo)

    const res = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: head,
      toNodeId: nodes[0],
    })
    expect(res.status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await res.json()) as { head: string; seq: number }
    expect(body.head).toBe(nodes[0])

    // Not just this request's opinion: the message route, asked separately,
    // reports the moved head too.
    expect(await currentHead(baseUrl, convo)).toBe(nodes[0])
  })

  it('marks a conversation deleted and destroys nothing', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)

    const res = await postCommand(baseUrl, `/conversations/${convo}/deletion`, {
      reason: 'user-request',
    })
    expect(res.status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = (await res.json()) as { seq: number }
    expect(body.seq).toBeGreaterThan(0)

    // Deletion is two steps and this route is the first one. The mark is on the
    // log, everything the conversation ever wrote is still readable, and the
    // conversation now shows up as one waiting for the second step.
    const events = await conversationEvents(driver, convo)
    expect(events.at(-1)?.type).toBe(CONVERSATION_DELETION_MARKED)
    expect(events.length).toBeGreaterThan(1)
    const marked = await findMarkedConversations({ driver, tenantId: toTenantId('t1') })
    expect(marked.map((one) => one.scope.conversationId)).toStrictEqual([toConversationId(convo)])

    // And the mark did what it is for: the conversation takes no more writes.
    expect((await postMessage(baseUrl, convo, 'still there?', null)).status).toBe(410)
  })

  it('answers 409 with the real head when a command claims a stale one', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)
    const nodes = await messageNodeIds(driver, convo)
    const before = (await conversationEvents(driver, convo)).length

    // `null` claims the conversation is empty, which it is not.
    const branchRes = await postCommand(baseUrl, `/conversations/${convo}/branches`, {
      expectedHeadNodeId: null,
      fromNodeId: nodes[0],
      reason: 'edit',
      text: 'hello, differently',
    })
    expect(branchRes.status).toBe(409)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const branchBody = (await branchRes.json()) as { error: string; actualHead: string | null }
    expect(branchBody).toStrictEqual({ error: 'stale-head', actualHead: nodes[1] })

    // The same encoding on the move route: one conflict shape, not two.
    const moveRes = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: nodes[0],
      toNodeId: nodes[0],
    })
    expect(moveRes.status).toBe(409)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await moveRes.json()) as unknown).toStrictEqual({
      error: 'stale-head',
      actualHead: nodes[1],
    })

    // A loser writes nothing.
    expect((await conversationEvents(driver, convo)).length).toBe(before)
  })

  it('answers 410 on every command route once the conversation is marked', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)
    const head = await currentHead(baseUrl, convo)

    expect(
      (await postCommand(baseUrl, `/conversations/${convo}/deletion`, { reason: 'user-request' }))
        .status,
    ).toBe(200)

    // Marking again included: a second delete is not a conflict, and the
    // conversation really is gone, so it gets the same answer as the rest.
    const gone = [
      await postCommand(baseUrl, `/conversations/${convo}/branches`, {
        expectedHeadNodeId: head,
        fromNodeId: head,
        reason: 'fork',
        text: 'anyone there',
      }),
      await postCommand(baseUrl, `/conversations/${convo}/path`, {
        expectedHeadNodeId: head,
        toNodeId: head,
      }),
      await postCommand(baseUrl, `/conversations/${convo}/deletion`, { reason: 'user-request' }),
    ]
    for (const res of gone) {
      expect(res.status).toBe(410)
      // oxlint-disable-next-line eslint/no-await-in-loop -- three bodies, read one at a time
      expect((await res.json()) as unknown).toStrictEqual({ error: 'deleted' })
    }
  })

  it('answers 410 for a conversation destroyed before this host opened it', async () => {
    // The other way a conversation is gone: no writer to fold a mark from, only
    // a tombstone, so this fails at the open rather than at the command. The
    // node id in the body is deliberately one that never existed — the 410 has
    // to win over any complaint about it.
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    const scope = { tenantId: toTenantId('t1'), conversationId: toConversationId(convo) }

    const writer = await openConversation(driver, scope, { secretHashKey: SECRET_HASH_KEY })
    await writer.markDeleted({
      traceId: traceId('trace_delete'),
      initiator: 'user',
      principal: principalId('usr_1'),
      reason: 'user-request',
    })
    await writer.close()
    expect(await destroyMarkedConversation({ driver, register: [], scope })).toStrictEqual({
      destroyed: true,
    })

    const res = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: null,
      toNodeId: 'node_never',
    })
    expect(res.status).toBe(410)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await res.json()) as { error: string }).toStrictEqual({ error: 'deleted' })
  })

  it('answers 400 for a node id this conversation has never held', async () => {
    // The sweep is on for the same reason it is on in the test below: this is
    // the one refusal that happens with the writer already leased, so the
    // close proves the lease came back on it too.
    const counter = countWriters()
    const { baseUrl } = await setup({ idleWriterSweepMs: 10 }, { wrapDriver: counter.wrap })
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)
    const head = await currentHead(baseUrl, convo)

    const res = await postCommand(baseUrl, `/conversations/${convo}/path`, {
      expectedHeadNodeId: head,
      toNodeId: 'node_never',
    })
    expect(res.status).toBe(400)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect(((await res.json()) as { error: string }).error).toContain('toNodeId')

    await waitFor(() => Promise.resolve(counter.counts.closed >= 1))
  })

  it('refuses a reason that is not one of the words the log accepts', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const res = await postCommand(baseUrl, `/conversations/${convo}/deletion`, {
      reason: 'because I said so',
    })
    expect(res.status).toBe(400)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect(((await res.json()) as { error: string }).error).toContain('user-request')
  })

  it('gives the writer back, so an idle sweep can still close it', async () => {
    // A lease never released pins its writer for the life of the process, and
    // nothing else in these tests would notice. The sweep only ever closes a
    // writer nobody holds, so a close here is the proof the route let go.
    const counter = countWriters()
    const { baseUrl } = await setup({ idleWriterSweepMs: 10 }, { wrapDriver: counter.wrap })
    const convo = freshConversationId()

    await sendAndSettle(baseUrl, convo, 'hello', null)
    const head = await currentHead(baseUrl, convo)
    const res = await postCommand(baseUrl, `/conversations/${convo}/branches`, {
      expectedHeadNodeId: head,
      fromNodeId: head,
      reason: 'fork',
      text: 'a second line',
    })
    expect(res.status).toBe(200)

    await waitFor(() => Promise.resolve(counter.counts.closed >= 1))
  })
})

/** Reads SSE frames for `ms` of silence, then closes. For asserting that something never arrives. */
async function collectFor(response: Response, ms: number): Promise<SseEvent[]> {
  const collector = sseCollector(response)
  let seen: readonly SseEvent[] = []
  try {
    await collector.collectUntil((events) => {
      seen = [...events]
      return false
    }, ms)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'SSE read timed out') throw error
  } finally {
    await collector.close()
  }
  return [...seen]
}

function asTenant(tenant: string): Record<string, string> {
  return { 'content-type': 'application/json', 'x-tenant': tenant }
}

/**
 * A request body that arrives in pieces with no `Content-Length`, the way a
 * client streaming its upload sends it. The host can only learn its size by
 * counting.
 */
function streamedBody(text: string, pieces: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  const step = Math.ceil(bytes.byteLength / pieces)
  let offset = 0
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close()
        return
      }
      controller.enqueue(bytes.slice(offset, offset + step))
      offset += step
    },
  })
}

describeBothHandlers('the body size cap', () => {
  const TOO_LARGE = { error: 'request body is larger than 200 bytes' }

  it('defaults to 1 MiB', () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(1024 * 1024)
  })

  it('refuses a body over the cap with a 413, and writes nothing', async () => {
    const { baseUrl, driver } = await setup({ maxBodyBytes: 200, allowedOrigins: '*' })
    const convo = freshConversationId()

    const res = await postMessage(baseUrl, convo, 'x'.repeat(500), null)
    expect(res.status).toBe(413)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await res.json()) as unknown).toStrictEqual(TOO_LARGE)
    expect(await conversationEvents(driver, convo)).toHaveLength(0)

    // The host still serves the next request, from the same client.
    const next = await postMessage(baseUrl, convo, 'short', null)
    expect(next.status).toBe(202)
  })

  it('counts a body that names no length, and refuses it once it passes the cap', async () => {
    const { baseUrl, driver } = await setup({ maxBodyBytes: 200 })
    const convo = freshConversationId()

    const body = JSON.stringify({ text: 'x'.repeat(500), expectedHeadNodeId: null })
    const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: streamedBody(body, 10),
      duplex: 'half',
    })
    expect(res.status).toBe(413)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await res.json()) as unknown).toStrictEqual(TOO_LARGE)
    expect(await conversationEvents(driver, convo)).toHaveLength(0)
  })

  it('reads a streamed body under the cap whole, even split inside a character', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()

    // Each "é" is two bytes, so 7 pieces cut some of them in half.
    const body = JSON.stringify({ text: 'é'.repeat(40), expectedHeadNodeId: null })
    const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: streamedBody(body, 7),
      duplex: 'half',
    })
    expect(res.status).toBe(202)
    const events = await conversationEvents(driver, convo)
    expect(JSON.stringify(events)).toContain('é'.repeat(40))
  })

  it('asks the resolver before reading the body, so a refused caller hears 401', async () => {
    const { baseUrl } = await setup({ maxBodyBytes: 200 })
    const convo = freshConversationId()

    const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-reject': '401' },
      body: JSON.stringify({ text: 'x'.repeat(500), expectedHeadNodeId: null }),
    })
    expect(res.status).toBe(401)
  })
})

describeBothHandlers('who is calling', () => {
  it('answers the 401 or 403 the resolver chose, and writes nothing', async () => {
    const { baseUrl, driver } = await setup({ allowedOrigins: '*' })
    const convo = freshConversationId()

    for (const status of ['401', '403']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two statuses, checked one at a time
      const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-reject': status },
        body: JSON.stringify({ text: 'hi', expectedHeadNodeId: null }),
      })
      expect(res.status).toBe(Number(status))
      expect(res.headers.get('access-control-allow-origin')).toBe('*')
      // oxlint-disable-next-line eslint/no-await-in-loop, typescript/no-unsafe-type-assertion
      expect((await res.json()) as unknown).toStrictEqual({
        error: status === '401' ? 'unauthenticated' : 'forbidden',
      })
    }

    // The stream refuses before it starts, so the caller gets a status and not
    // an event stream that never says anything.
    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`, {
      headers: { 'x-reject': '401' },
    })
    expect(stream.status).toBe(401)
    expect(stream.headers.get('content-type')).toBe('application/json')

    expect(await conversationEvents(driver, convo)).toHaveLength(0)
  })

  it('asks the resolver nothing for a preflight or an unknown path', async () => {
    let asked = 0
    const { baseUrl } = await setup({
      allowedOrigins: '*',
      identity: () => {
        asked += 1
        throw new IdentityRejectedError(401)
      },
    })

    const preflight = await fetch(`${baseUrl}/conversations/c/messages`, { method: 'OPTIONS' })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization')
    expect((await fetch(`${baseUrl}/nope`)).status).toBe(404)
    expect(asked).toBe(0)
  })

  it('ignores a tenant and principal written into the body', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()

    const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 't2',
        principal: 'usr_somebody_else',
        text: 'hi',
        expectedHeadNodeId: null,
      }),
    })
    expect(res.status).toBe(202)

    // The message landed in the resolved tenant, as the resolved principal.
    const events = await conversationEvents(driver, convo)
    expect(events[0]).toMatchObject({ type: MESSAGE_APPENDED, principal: 'usr_1' })
    const elsewhere = await readStream(driver, {
      scope: 'conversation',
      tenantId: toTenantId('t2'),
      conversationId: toConversationId(convo),
    })
    expect(elsewhere).toHaveLength(0)
  })

  it("keeps one tenant out of another tenant's conversation and run", async () => {
    // Tenant t1 owns the conversation. Its run pauses on a client-side tool,
    // and once answered it hangs in the adapter, so the test can reach the run
    // both paused and in flight.
    const { baseUrl, driver } = await setup({
      adapter: pauseThenHangAdapter(),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const convo = freshConversationId()
    const sent = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: asTenant('t1'),
      body: JSON.stringify({ text: 'please approve', expectedHeadNodeId: null }),
    })
    expect(sent.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId, head } = (await sent.json()) as { runId: string; head: string }
    await waitFor(async () => {
      const state = await fetchRunState(baseUrl, runId, 't1', convo)
      return state.pausedToolCallId === APPROVE_CALL.toolCallId
    })
    const before = await conversationEvents(driver, convo)
    const runBefore = await readStream(driver, {
      scope: 'run',
      tenantId: toTenantId('t1'),
      conversationId: toConversationId(convo),
      runId: toRunId(runId),
    })

    // Read: t2 sees no such run, and its stream of the same id is empty.
    const runRes = await fetch(`${baseUrl}/runs/${runId}?conversationId=${convo}`, {
      headers: asTenant('t2'),
    })
    expect(runRes.status).toBe(404)
    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream?runId=${runId}`, {
      headers: asTenant('t2'),
    })
    expect(stream.status).toBe(200)
    const streamed = await collectSseUntil(stream, (seen) => hasEvent(seen, 'caught-up'))
    expect(streamed.map((event) => event.event)).toStrictEqual(['caught-up'])

    // Write: every command lands in t2's own empty conversation of that id,
    // or is refused there. None of them reaches t1's.
    const asT2 = (path: string, body: Record<string, unknown>): Promise<Response> =>
      fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: asTenant('t2'),
        body: JSON.stringify(body),
      })
    const stale = await asT2(`/conversations/${convo}/messages`, {
      text: 'let me in',
      expectedHeadNodeId: head,
    })
    expect(stale.status).toBe(409)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect(((await stale.json()) as { actualHead: unknown }).actualHead).toBeNull()
    const branch = await asT2(`/conversations/${convo}/branches`, {
      expectedHeadNodeId: head,
      fromNodeId: head,
      reason: 'fork',
      text: 'let me in',
    })
    expect(branch.status).toBe(400)
    const path = await asT2(`/conversations/${convo}/path`, {
      expectedHeadNodeId: head,
      toNodeId: head,
    })
    expect(path.status).toBe(400)
    const answer = await asT2(`/runs/${runId}/tool-result`, {
      conversationId: convo,
      toolCallId: APPROVE_CALL.toolCallId,
      result: { content: 'approved by the wrong tenant' },
    })
    expect(answer.status).toBe(404)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await answer.json()) as unknown).toStrictEqual({ error: 'no-such-run' })
    const deletion = await asT2(`/conversations/${convo}/deletion`, { reason: 'user-request' })
    expect(deletion.status).toBe(200)

    expect(await conversationEvents(driver, convo)).toStrictEqual(before)
    expect(
      await readStream(driver, {
        scope: 'run',
        tenantId: toTenantId('t1'),
        conversationId: toConversationId(convo),
        runId: toRunId(runId),
      }),
    ).toStrictEqual(runBefore)
    expect((await fetchRunState(baseUrl, runId, 't1', convo)).pausedToolCallId).toBe(
      APPROVE_CALL.toolCallId,
    )

    // Cancel: t1 answers its tool call and the run goes back in flight. t2
    // cannot cancel it, and t1 still can.
    const resumed = await fetch(`${baseUrl}/runs/${runId}/tool-result`, {
      method: 'POST',
      headers: asTenant('t1'),
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: APPROVE_CALL.toolCallId,
        result: { content: 'yes' },
      }),
    })
    expect(resumed.status).toBe(202)
    const wrongCancel = await fetch(`${baseUrl}/runs/${runId}/cancel`, {
      method: 'POST',
      headers: asTenant('t2'),
    })
    expect(wrongCancel.status).toBe(404)
    expect((await fetchRunState(baseUrl, runId, 't1', convo)).finished).toBe(false)
    const rightCancel = await fetch(`${baseUrl}/runs/${runId}/cancel`, {
      method: 'POST',
      headers: asTenant('t1'),
    })
    expect(rightCancel.status).toBe(202)
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)
  })

  it("does not hand one tenant another tenant's live tokens when their ids run together", async () => {
    // Tenant `a` with conversation `b:c`, and tenant `a:b` with conversation
    // `c`. Joined with a colon, both are `a:b:c`, and the delta bus would
    // carry `a`'s streaming text to `a:b`'s viewer.
    const { baseUrl } = await setup({ adapter: delayedAdapter(150, 'for tenant a only') })

    const watcher = await fetch(`${baseUrl}/conversations/c/stream`, { headers: asTenant('a:b') })
    expect(watcher.status).toBe(200)
    const watched = collectFor(watcher, 500)

    const sent = await fetch(`${baseUrl}/conversations/${encodeURIComponent('b:c')}/messages`, {
      method: 'POST',
      headers: asTenant('a'),
      body: JSON.stringify({ text: 'hello', expectedHeadNodeId: null }),
    })
    expect(sent.status).toBe(202)

    expect((await watched).map((event) => event.event)).toStrictEqual(['caught-up'])
  })
})

/** A delta bus that counts live subscriptions, so a test can see a stream let go. */
function countingBus(): { bus: DeltaBus; live: () => number } {
  const inner = new RunBus()
  let live = 0
  return {
    live: () => live,
    bus: {
      publish: (key, event) => {
        inner.publish(key, event)
      },
      subscribe: (key, listener) => {
        live += 1
        const unsubscribe = inner.subscribe(key, listener)
        let dropped = false
        return () => {
          if (dropped) return
          dropped = true
          live -= 1
          unsubscribe()
        }
      },
    },
  }
}

const LOOKUP: ToolDeclaration = {
  name: 'lookup',
  description: 'Looks something up in the caller’s own data',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

const LOOKUP_CALL: ToolCall = {
  toolCallId: toolCallId('call_lookup'),
  name: 'lookup',
  arguments: inlineText('{}', ['tool-io'], 'application/json'),
}

/**
 * Asks for `lookup` on a turn's first step and answers in text on the next.
 *
 * It keeps no count of its own, so two turns can share it at once. The test
 * renderer writes only how many blocks a request holds. A first step holds two:
 * the system region, which carries the notice on how to read tool results, and
 * the user's question. A later step adds the call and its result.
 */
function lookupAdapter(): ModelAdapter {
  return {
    providerId: 'fake',
    send(request): Promise<ModelResponse> {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { blocks } = JSON.parse(new TextDecoder().decode(request.body)) as { blocks: number }
      const first = blocks === 2
      return Promise.resolve({
        parts: first ? [] : [inlineText('found it', ['model-output'])],
        deltaCount: first ? 0 : 1,
        ...(first ? { toolCalls: [LOOKUP_CALL] } : {}),
        stopReason: first ? 'tool-use' : 'end',
        usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: {} },
      })
    },
  }
}

/** Sends one message as `tenant` and `principal`, and returns the run it started. */
async function sendAs(
  baseUrl: string,
  convo: string,
  tenant: string,
  principal: string,
  text: string,
): Promise<string> {
  const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
    method: 'POST',
    headers: { ...asTenant(tenant), 'x-principal': principal },
    body: JSON.stringify({ text, expectedHeadNodeId: null }),
  })
  expect(res.status).toBe(202)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return ((await res.json()) as { runId: string }).runId
}

/** The text of the last user message on the path a handler was given. */
function question(context: ToolContext | undefined): string | undefined {
  const part = context?.path.findLast((message) => message.role === 'user')?.parts[0]
  return part?.kind === 'inline' ? part.data : undefined
}

describeBothHandlers('what a tool handler is told', () => {
  it('names the tenant, conversation, principal and run it serves', async () => {
    const seen: ToolContext[] = []
    const lookup: ToolHandler = {
      declaration: LOOKUP,
      run: (_args, context) => {
        seen.push(context)
        return { content: 'one recipe' }
      },
    }
    const { baseUrl } = await setup({
      adapter: lookupAdapter(),
      tools: toolRegistry([lookup]),
    })
    const convo = freshConversationId()

    const runId = await sendAs(baseUrl, convo, 't1', 'usr_a', 'any rain today?')
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)

    expect(seen).toHaveLength(1)
    expect(seen[0]?.scope).toStrictEqual({ tenantId: 't1', conversationId: convo })
    expect(seen[0]?.principal).toBe('usr_a')
    expect(seen[0]?.runId).toBe(runId)
    expect(question(seen[0])).toBe('any rain today?')
  })

  it('gives two turns running at once for two tenants each their own', async () => {
    // Each handler waits until both are inside it, so the two calls overlap
    // for certain. The wait gives up after a while, so a host that ran the
    // turns one after the other fails the `overlapped` check and does not hang.
    const seen: ToolContext[] = []
    const overlapped: boolean[] = []
    const inside = Promise.withResolvers<void>()
    const lookup: ToolHandler = {
      declaration: LOOKUP,
      run: async (_args, context) => {
        seen.push(context)
        if (seen.length === 2) inside.resolve()
        overlapped.push(
          await Promise.race([
            inside.promise.then(() => true),
            new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
          ]),
        )
        return { content: `recipes for ${context.scope.tenantId}` }
      },
    }
    const { baseUrl } = await setup({
      adapter: lookupAdapter(),
      tools: toolRegistry([lookup]),
    })
    // One conversation id for both. The tenant alone keeps them apart.
    const convo = freshConversationId()

    const [runA, runB] = await Promise.all([
      sendAs(baseUrl, convo, 't1', 'usr_a', 'rain for t1'),
      sendAs(baseUrl, convo, 't2', 'usr_b', 'rain for t2'),
    ])
    await waitFor(async () => (await fetchRunState(baseUrl, runA, 't1', convo)).finished)
    await waitFor(async () => (await fetchRunState(baseUrl, runB, 't2', convo)).finished)

    expect(overlapped).toStrictEqual([true, true])
    const byTenant = new Map(seen.map((context) => [context.scope.tenantId as string, context]))
    expect(byTenant.get('t1')).toMatchObject({
      scope: { tenantId: 't1', conversationId: convo },
      principal: 'usr_a',
      runId: runA,
    })
    expect(byTenant.get('t2')).toMatchObject({
      scope: { tenantId: 't2', conversationId: convo },
      principal: 'usr_b',
      runId: runB,
    })
    expect(question(byTenant.get('t1'))).toBe('rain for t1')
    expect(question(byTenant.get('t2'))).toBe('rain for t2')
  })
})

/** Keeps every request a step renders, so a test can look for a slot's text in it. */
function recordingRenderer(): { renderer: Renderer; rendered: RenderInput[] } {
  const rendered: RenderInput[] = []
  return {
    rendered,
    renderer: {
      ...jsonRenderer,
      render(input) {
        rendered.push(input)
        return jsonRenderer.render(input)
      },
    },
  }
}

describeBothHandlers('hooks and slots', () => {
  it('runs the host’s hook before every step, a resumed one too, and renders its slot', async () => {
    const seen: { scope: unknown; runId: string; stepIndex: number }[] = []
    const pinnedNote: ProposalHook = {
      id: 'pinned-note',
      version: 'test@1',
      async run(context) {
        seen.push({ scope: context.scope, runId: context.runId, stepIndex: context.stepIndex })
        await context.propose({
          op: 'state.set',
          slot: 'pinned-note',
          scope: 'run',
          initiator: 'system',
          member: {
            kind: 'value',
            value: inlineText(`note for ${context.scope.tenantId} at step ${context.stepIndex}`),
          },
        })
      },
    }
    const { renderer, rendered } = recordingRenderer()
    const { baseUrl } = await setup({
      renderer,
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
      slots: {
        declarations: [
          {
            name: 'pinned-note',
            shape: 'register',
            member: 'value',
            scope: 'run',
            addBy: ['system'],
            removeBy: ['system'],
            onRemoved: 'tombstone',
          },
        ],
      },
      hooks: proposalHookRegistry([pinnedNote]),
    })
    const convo = freshConversationId()

    const runId = await sendAs(baseUrl, convo, 't1', 'usr_a', 'please approve')
    await waitFor(
      async () =>
        (await fetchRunState(baseUrl, runId, 't1', convo)).pausedToolCallId ===
        APPROVE_CALL.toolCallId,
    )
    const resumeRes = await fetch(`${baseUrl}/runs/${runId}/tool-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant': 't1' },
      body: JSON.stringify({
        conversationId: convo,
        toolCallId: APPROVE_CALL.toolCallId,
        result: { content: 'yes' },
      }),
    })
    expect(resumeRes.status).toBe(202)
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)

    const scope = { tenantId: 't1', conversationId: convo }
    expect(seen).toStrictEqual([
      { scope, runId, stepIndex: 0 },
      { scope, runId, stepIndex: 1 },
    ])
    expect(rendered).toHaveLength(2)
    expect(JSON.stringify(rendered[0]?.blocks)).toContain('note for t1 at step 0')
    expect(JSON.stringify(rendered[1]?.blocks)).toContain('note for t1 at step 1')
  })
})

describeBothHandlers('mounting and disconnecting', () => {
  it('serves the routes under a base path and nothing outside it', async () => {
    const { baseUrl } = await setup({ basePath: '/whorl/' })
    const convo = freshConversationId()

    const sent = await fetch(`${baseUrl}/whorl/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello', expectedHeadNodeId: null }),
    })
    expect(sent.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sent.json()) as { runId: string }

    const stream = await fetch(`${baseUrl}/whorl/conversations/${convo}/stream?runId=${runId}`)
    expect(stream.status).toBe(200)
    expect(stream.headers.get('content-type')).toBe('text/event-stream')
    const events = await collectSseUntil(stream, (seen) => hasEvent(seen, 'run.completed'))
    expect(events.filter((event) => event.event === 'message.appended')).toHaveLength(2)

    const state = await fetch(`${baseUrl}/whorl/runs/${runId}?conversationId=${convo}`)
    expect(state.status).toBe(200)

    // The bare path, and a path that only starts with the same letters, are
    // the outer server's business and answer 404 here.
    for (const outside of [`/conversations/${convo}/stream`, `/whorlish/runs/${runId}`]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- two paths, checked one at a time
      expect((await fetch(`${baseUrl}${outside}`)).status).toBe(404)
    }
  })

  it('refuses a base path that does not start with a slash', () => {
    expect(() =>
      createHttpHost({
        driver: new SqliteDriver({ path: ':memory:' }),
        identity: headerIdentity,
        basePath: 'whorl',
        secretHashKey: SECRET_HASH_KEY,
        renderer: jsonRenderer,
        adapter: scriptedAdapter([]),
        model: 'fake-1',
        modelSettings: { maxOutputTokens: 64 },
        assembly: { budgetLimit: 100_000 },
      }),
    ).toThrow(TypeError)
  })

  it('drops the stream subscription when the client aborts its request', async () => {
    const counting = countingBus()
    const { baseUrl } = await setup({ bus: counting.bus })
    const convo = freshConversationId()

    const disconnect = new AbortController()
    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`, {
      signal: disconnect.signal,
    })
    expect(stream.status).toBe(200)
    await waitFor(() => Promise.resolve(counting.live() === 1))

    disconnect.abort()
    await waitFor(() => Promise.resolve(counting.live() === 0))
  })

  it('drops the stream subscription when the client stops reading the body', async () => {
    const counting = countingBus()
    const { baseUrl } = await setup({ bus: counting.bus })
    const convo = freshConversationId()

    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`)
    const collector = sseCollector(stream)
    await collector.collectUntil((seen) => hasEvent(seen, 'caught-up'))
    expect(counting.live()).toBe(1)

    await collector.close()
    await waitFor(() => Promise.resolve(counting.live() === 0))
  })

  it('ends an open stream when the host closes', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`)
    const body = stream.body
    if (body === null) throw new Error('expected a streaming body')
    const reader = body.getReader()

    const host = opened.at(-1)?.host
    if (host === undefined) throw new Error('expected an open host')
    await host.close()

    // Reads whatever was already sent, then sees the end of the body. A body
    // left open would time a read out instead.
    let ended = false
    while (!ended) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- draining one body to its end
      ended = (await readWithTimeout(reader, 2000)).done
    }
    expect(ended).toBe(true)
  })
})

describeBothHandlers('the protocol version', () => {
  const REFUSAL = { error: 'unsupported-protocol', supported: [CLIENT_PROTOCOL_VERSION] }

  it('echoes the version on every answer and on the caught-up frame', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const sent = await postMessage(baseUrl, convo, 'hello', null)
    expect(sent.status).toBe(202)
    expect(sent.headers.get(CLIENT_PROTOCOL_HEADER)).toBe('1')

    const stale = await postMessage(baseUrl, convo, 'again', null)
    expect(stale.status).toBe(409)
    expect(stale.headers.get(CLIENT_PROTOCOL_HEADER)).toBe('1')

    const refused = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-reject': '401' },
      body: JSON.stringify({ text: 'hi', expectedHeadNodeId: null }),
    })
    expect(refused.status).toBe(401)
    expect(refused.headers.get(CLIENT_PROTOCOL_HEADER)).toBe('1')

    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`)
    expect(stream.headers.get(CLIENT_PROTOCOL_HEADER)).toBe('1')
    const frames = await collectSseUntil(stream, (seen) => hasEvent(seen, 'caught-up'))
    expect(frames.find((frame) => frame.event === 'caught-up')?.data).toStrictEqual({
      protocol: CLIENT_PROTOCOL_VERSION,
    })
  })

  it('refuses a request that names no version with a 406, before the resolver or the route', async () => {
    let asked = 0
    const { baseUrl, driver } = await setup({
      allowedOrigins: '*',
      identity: () => {
        asked += 1
        return { tenantId: 't1', principal: 'usr_1' }
      },
    })
    const convo = freshConversationId()

    const res = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [OMIT_PROTOCOL]: '1' },
      body: JSON.stringify({ text: 'hi', expectedHeadNodeId: null }),
    })
    expect(res.status).toBe(406)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get(CLIENT_PROTOCOL_HEADER)).toBe('1')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await res.json()) as unknown).toStrictEqual(REFUSAL)

    // The stream refuses the same way, with a JSON body and no events.
    const stream = await fetch(`${baseUrl}/conversations/${convo}/stream`, {
      headers: { [OMIT_PROTOCOL]: '1' },
    })
    expect(stream.status).toBe(406)
    expect(stream.headers.get('content-type')).toBe('application/json')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((await stream.json()) as unknown).toStrictEqual(REFUSAL)

    expect(asked).toBe(0)
    expect(await conversationEvents(driver, convo)).toHaveLength(0)
  })

  it.each(['2', '0', '01', '1.0', 'v1', ''])(
    'refuses version %j with a 406 on every route',
    async (version) => {
      const { baseUrl, driver } = await setup()
      const convo = freshConversationId()
      const headers = { 'content-type': 'application/json', [CLIENT_PROTOCOL_HEADER]: version }

      const routes: [string, RequestInit][] = [
        [
          `/conversations/${convo}/messages`,
          { method: 'POST', body: '{"text":"hi","expectedHeadNodeId":null}' },
        ],
        [`/conversations/${convo}/branches`, { method: 'POST', body: '{}' }],
        [`/conversations/${convo}/path`, { method: 'POST', body: '{}' }],
        [`/conversations/${convo}/deletion`, { method: 'POST', body: '{}' }],
        [`/conversations/${convo}/stream`, {}],
        ['/runs/run_1/tool-result', { method: 'POST', body: '{}' }],
        ['/runs/run_1/tool-decision', { method: 'POST', body: '{}' }],
        ['/runs/run_1/cancel', { method: 'POST' }],
        [`/runs/run_1?conversationId=${convo}`, {}],
      ]
      for (const [path, init] of routes) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one route at a time
        const res = await fetch(`${baseUrl}${path}`, { ...init, headers })
        // oxlint-disable-next-line eslint/no-await-in-loop -- read before the next route
        const body: unknown = await res.json()
        // The path rides along so a failure names the route that answered.
        expect({ path, status: res.status, body }).toStrictEqual({
          path,
          status: 406,
          body: REFUSAL,
        })
      }
      expect(await conversationEvents(driver, convo)).toHaveLength(0)
    },
  )

  it('lets a browser send the version header and read it back', async () => {
    const { baseUrl } = await setup({ allowedOrigins: '*' })
    const preflight = await fetch(`${baseUrl}/conversations/c/messages`, { method: 'OPTIONS' })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-headers')).toContain(CLIENT_PROTOCOL_HEADER)
    expect(preflight.headers.get('access-control-expose-headers')).toBe(CLIENT_PROTOCOL_HEADER)
  })
})

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

async function upload(
  baseUrl: string,
  convo: string,
  bytes: Uint8Array,
  mediaType: string,
  name?: string,
  tenant = 't1',
): Promise<Response> {
  const query = name === undefined ? '' : `?name=${encodeURIComponent(name)}`
  return await fetch(`${baseUrl}/conversations/${convo}/blobs${query}`, {
    method: 'POST',
    headers: { 'content-type': mediaType, 'x-tenant': tenant },
    body: bytes,
  })
}

function fetchBlob(baseUrl: string, convo: string, uri: string, tenant = 't1') {
  return fetch(`${baseUrl}/conversations/${convo}/blobs?uri=${encodeURIComponent(uri)}`, {
    headers: { 'x-tenant': tenant },
  })
}

describeBothHandlers('images and files', () => {
  async function uploaded(baseUrl: string, convo: string): Promise<UploadedFile> {
    const res = await upload(baseUrl, convo, PNG, 'image/png', 'cat.png')
    expect(res.status).toBe(201)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return (await res.json()) as UploadedFile
  }

  it('stores an upload, and a message naming it shows the model the bytes', async () => {
    const recording = recordingRenderer()
    const { baseUrl, driver } = await setup({ renderer: recording.renderer })
    const convo = freshConversationId()
    const file = await uploaded(baseUrl, convo)
    expect(file).toStrictEqual({
      uri: expect.stringMatching(/^blob:sha256:/),
      mediaType: 'image/png',
      bytes: PNG.length,
      hash: expect.stringMatching(/^sha256:/),
      name: 'cat.png',
    })

    const res = await postCommand(baseUrl, `/conversations/${convo}/messages`, {
      text: 'what is this?',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: file.mediaType, name: file.name }],
    })
    expect(res.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const sent = (await res.json()) as { runId: string }
    await waitFor(async () => (await fetchRunState(baseUrl, sent.runId, 't1', convo)).finished)

    const asked = (await conversationEvents(driver, convo)).find(
      (event) => event.type === MESSAGE_APPENDED,
    )
    expect(asked?.payload).toMatchObject({
      role: 'user',
      parts: [
        { kind: 'inline', data: 'what is this?' },
        {
          kind: 'ref',
          uri: file.uri,
          bytes: PNG.length,
          hash: file.hash,
          name: 'cat.png',
          tags: ['user-content'],
        },
      ],
    })
    expect(recording.rendered[0]?.blocks.at(-1)?.parts.at(-1)).toStrictEqual({
      kind: 'media',
      mediaType: 'image/png',
      name: 'cat.png',
      data: Buffer.from(PNG).toString('base64'),
      bytes: PNG.length,
    })
  })

  it('takes a message of files alone, and refuses one with neither text nor files', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const file = await uploaded(baseUrl, convo)
    const empty = await postCommand(baseUrl, `/conversations/${convo}/messages`, {
      text: '',
      expectedHeadNodeId: null,
    })
    expect(empty.status).toBe(400)
    const filesOnly = await postCommand(baseUrl, `/conversations/${convo}/messages`, {
      text: '',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: 'image/png' }],
    })
    expect(filesOnly.status).toBe(202)
  })

  it('refuses a type the host does not take, and a file over the size cap', async () => {
    const { baseUrl } = await setup({ uploads: { maxBytes: 8 } })
    const convo = freshConversationId()
    const html = await upload(baseUrl, convo, new TextEncoder().encode('<b>x</b>'), 'text/html')
    expect(html.status).toBe(415)
    expect(await html.json()).toStrictEqual({ error: 'unsupported-media', mediaType: 'text/html' })
    const big = await upload(baseUrl, convo, PNG, 'image/png')
    expect(big.status).toBe(413)
  })

  it('takes a whole family of types when the host lists one with /*', async () => {
    const { baseUrl } = await setup({ uploads: { mediaTypes: ['image/*'] } })
    const convo = freshConversationId()
    expect((await upload(baseUrl, convo, PNG, 'image/avif')).status).toBe(201)
    expect((await upload(baseUrl, convo, PNG, 'application/pdf')).status).toBe(415)
  })

  it('refuses a file name with a path in it', async () => {
    const { baseUrl } = await setup()
    const res = await upload(baseUrl, freshConversationId(), PNG, 'image/png', '../etc/passwd')
    expect(res.status).toBe(400)
  })

  it('refuses a message naming a file another conversation holds, or claiming another type', async () => {
    const { baseUrl } = await setup()
    const first = freshConversationId()
    const second = freshConversationId()
    const file = await uploaded(baseUrl, first)
    const elsewhere = await postCommand(baseUrl, `/conversations/${second}/messages`, {
      text: 'look',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: 'image/png' }],
    })
    expect(elsewhere.status).toBe(400)
    const retyped = await postCommand(baseUrl, `/conversations/${first}/messages`, {
      text: 'look',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: 'text/html' }],
    })
    expect(retyped.status).toBe(400)
  })

  it('refuses more files than a message may carry', async () => {
    const { baseUrl } = await setup({ uploads: { maxFiles: 1 } })
    const convo = freshConversationId()
    const file = await uploaded(baseUrl, convo)
    const res = await postCommand(baseUrl, `/conversations/${convo}/messages`, {
      text: 'look',
      expectedHeadNodeId: null,
      files: [file, file].map(({ uri, mediaType }) => ({ uri, mediaType })),
    })
    expect(res.status).toBe(400)
  })

  it('serves a file a message names, with headers that keep scripts from running', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const file = await uploaded(baseUrl, convo)

    // Uploaded but named by no message yet: nothing to serve.
    expect((await fetchBlob(baseUrl, convo, file.uri)).status).toBe(404)

    await postCommand(baseUrl, `/conversations/${convo}/messages`, {
      text: 'look',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: 'image/png' }],
    })
    const res = await fetchBlob(baseUrl, convo, file.uri)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
    expect(new Uint8Array(await res.arrayBuffer())).toStrictEqual(PNG)

    // Another tenant's caller cannot reach it under the same conversation id.
    expect((await fetchBlob(baseUrl, convo, file.uri, 't2')).status).toBe(404)
  })

  it('carries files on a branch too', async () => {
    const { baseUrl, driver } = await setup()
    const convo = freshConversationId()
    await sendAndSettle(baseUrl, convo, 'hello', null)
    const nodes = await messageNodeIds(driver, convo)
    const head = await currentHead(baseUrl, convo)
    const file = await uploaded(baseUrl, convo)
    const res = await postCommand(baseUrl, `/conversations/${convo}/branches`, {
      expectedHeadNodeId: head,
      fromNodeId: nodes[0],
      reason: 'edit',
      text: 'this instead',
      files: [{ uri: file.uri, mediaType: 'image/png', name: 'cat.png' }],
    })
    expect(res.status).toBe(200)
    const last = (await conversationEvents(driver, convo)).at(-1)
    expect(last?.payload).toMatchObject({
      parts: [{ kind: 'inline' }, { kind: 'ref', uri: file.uri, name: 'cat.png' }],
    })
  })
})
