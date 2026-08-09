import { createServer, type Server } from 'node:http'
import type { ToolCall } from '@rharvey/whorl-conversation'
import { toolCallId } from '@rharvey/whorl-events'
import type { StorageDriver } from '@rharvey/whorl-log'
import {
  inlineText,
  ModelStreamError,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '@rharvey/whorl-run'
import type { ToolDeclaration } from '@rharvey/whorl-tools'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createHttpHost, type HttpHost, type HttpHostOptions } from './host.js'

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
      sampling: input.sampling,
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

/** Never resolves on its own — only settles (as a cancellation) once `signal` aborts. */
function hangingAdapter(): ModelAdapter {
  return {
    providerId: 'fake',
    send(_request, options): Promise<ModelResponse> {
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          'abort',
          () => {
            reject(
              new ModelStreamError(
                'cancelled',
                'aborted',
                { parts: [], deltaCount: 0 },
                { retriable: false },
              ),
            )
          },
          { once: true },
        )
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

let conversationCounter = 0
function freshConversationId(): string {
  conversationCounter += 1
  return `conv_${conversationCounter}`
}

const opened: { server: Server; host: HttpHost; driver: StorageDriver }[] = []

async function setup(
  over: Partial<HttpHostOptions> = {},
): Promise<{ baseUrl: string; driver: StorageDriver }> {
  const driver = new SqliteDriver({ path: ':memory:' })
  const host = createHttpHost({
    driver,
    secretHashKey: SECRET_HASH_KEY,
    renderer: jsonRenderer,
    adapter: scriptedAdapter([{ text: 'hi there' }]),
    model: 'fake-1',
    sampling: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => NOW,
    pollIntervalMs: 15,
    ...over,
  })
  const server = createServer(host.requestListener)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  opened.push({ server, host, driver })

  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return { baseUrl: `http://127.0.0.1:${address.port}`, driver }
}

afterEach(async () => {
  const closing = opened.splice(0)
  await Promise.all(
    closing.map(async ({ server, host, driver }) => {
      await host.close()
      await driver.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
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

/** Reads SSE frames off `response.body` until `until` says stop, or a read stalls. */
async function collectSseUntil(
  response: Response,
  until: (events: readonly SseEvent[]) => boolean,
  perReadTimeoutMs = 2000,
): Promise<SseEvent[]> {
  const body = response.body
  if (body === null) throw new Error('expected a streaming body')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const events: SseEvent[] = []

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
  await reader.cancel()
  return events
}

function hasEvent(events: readonly SseEvent[], type: string): boolean {
  return events.some((event) => event.event === type)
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
}

async function fetchRunState(
  baseUrl: string,
  runId: string,
  tenantId: string,
  conversationId: string,
): Promise<RunStateBody> {
  const res = await fetch(
    `${baseUrl}/runs/${runId}?tenantId=${tenantId}&conversationId=${conversationId}`,
  )
  expect(res.status).toBe(200)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (await res.json()) as RunStateBody
}

describe('createHttpHost', () => {
  it('sends a message, gets a 202, and the SSE stream shows the exchange', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 't1',
        principal: 'usr_1',
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const sent = (await sendRes.json()) as { runId: string; head: string; seq: number }
    expect(sent.runId).toBeTypeOf('string')

    const streamRes = await fetch(
      `${baseUrl}/conversations/${convo}/stream?tenantId=t1&runId=${sent.runId}`,
    )
    expect(streamRes.status).toBe(200)

    const events = await collectSseUntil(streamRes, (seen) => hasEvent(seen, 'caught-up'))

    const messageEvents = events.filter((event) => event.event === 'message.appended')
    expect(messageEvents).toHaveLength(2)
    expect(hasEvent(events, 'run.completed')).toBe(true)
  })

  it('rejects a second message that still claims an empty conversation with a 409', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const send = (): Promise<Response> =>
      fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: 't1',
          principal: 'usr_1',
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
        tenantId: 't1',
        principal: 'usr_1',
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
        tenantId: 't1',
        conversationId: convo,
        principal: 'usr_1',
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
        tenantId: 't1',
        principal: 'usr_1',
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
          tenantId: 't1',
          conversationId: convo,
          principal: 'usr_1',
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
        tenantId: 't1',
        principal: 'usr_1',
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    // Let the turn finish before either stream connects, so both see a
    // stable, fully-written history rather than racing the run.
    await waitFor(async () => (await fetchRunState(baseUrl, runId, 't1', convo)).finished)

    const fullRes = await fetch(`${baseUrl}/conversations/${convo}/stream?tenantId=t1`)
    const full = await collectSseUntil(fullRes, (seen) => hasEvent(seen, 'caught-up'))
    const fullMessages = full.filter((event) => event.event === 'message.appended')
    expect(fullMessages).toHaveLength(2)

    const resumedRes = await fetch(
      `${baseUrl}/conversations/${convo}/stream?tenantId=t1&sinceConversationSeq=1`,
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
        tenantId: 't1',
        principal: 'usr_1',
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
  })

  it('an unknown route is a 404', async () => {
    const { baseUrl } = await setup()
    const res = await fetch(`${baseUrl}/nope`)
    expect(res.status).toBe(404)
  })

  it('handles an OPTIONS preflight and sets CORS headers on success and error responses', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const preflight = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'OPTIONS',
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*')

    const send = (): Promise<Response> =>
      fetch(`${baseUrl}/conversations/${convo}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: 't1',
          principal: 'usr_1',
          text: 'hi',
          expectedHeadNodeId: null,
        }),
      })

    const first = await send()
    expect(first.status).toBe(202)
    expect(first.headers.get('access-control-allow-origin')).toBe('*')

    // The 409 path goes through the same `writeJson` — a fix that only
    // touched the happy path would fail this half.
    const second = await send()
    expect(second.status).toBe(409)
    expect(second.headers.get('access-control-allow-origin')).toBe('*')
  })

  it('never delivers a durable event twice over one SSE connection', async () => {
    const { baseUrl } = await setup({ adapter: delayedAdapter(150, 'hi there') })
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 't1',
        principal: 'usr_1',
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    // Connect while the run is still in flight, so a live bus delivery and
    // the log tail's next poll both get a chance at the same durable events.
    const streamRes = await fetch(
      `${baseUrl}/conversations/${convo}/stream?tenantId=t1&runId=${runId}`,
    )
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

  it('rejects a principal containing "@" with 400, not 500', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()

    const sendRes = await fetch(`${baseUrl}/conversations/${convo}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 't1',
        principal: 'a@b',
        text: 'hi',
        expectedHeadNodeId: null,
      }),
    })
    expect(sendRes.status).toBe(400)

    const resumeRes = await fetch(`${baseUrl}/runs/run_x/tool-result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tenantId: 't1',
        conversationId: convo,
        principal: 'a@b',
        toolCallId: 'call_x',
        result: { content: 'yes' },
      }),
    })
    expect(resumeRes.status).toBe(400)
  })

  it('GET /runs/:id for a run that never existed is a 404, not a 200', async () => {
    const { baseUrl } = await setup()
    const convo = freshConversationId()
    const res = await fetch(`${baseUrl}/runs/run_never_started?tenantId=t1&conversationId=${convo}`)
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
        tenantId: 't1',
        principal: 'usr_1',
        text: 'hello',
        expectedHeadNodeId: null,
      }),
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { runId } = (await sendRes.json()) as { runId: string }

    const state = await fetchRunState(baseUrl, runId, 't1', convo)
    expect(state.finished).toBe(false)
  })
})
