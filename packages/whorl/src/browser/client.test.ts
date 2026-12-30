import { createServer, type Server } from 'node:http'
import type { ToolCall } from '../conversation/index.js'
import { toolCallId } from '../events/index.js'
import {
  createHttpHost,
  insecureLocalDevIdentity,
  type HttpHost,
  type HttpHostOptions,
} from '../http/index.js'
import type { StorageDriver } from '../log/index.js'
import {
  inlineText,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '../run/index.js'
import { proposalHookRegistry } from '../run/hook.js'
import { ModelStreamError } from '../run/model.js'
import {
  toolRegistry,
  type ReadOnlyTool,
  type ToolDeclaration,
  type ToolHandler,
} from '../tools/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConversationClient, type ClientState, type ConversationClient } from './client.js'
import { IDENTITY_HEADERS, startHost, startRefusingHost } from './protocol.test-support.js'
import { listConversations } from './transport.js'
import { AccessDeniedError, StaleHeadConflict, UnsupportedProtocolError } from './types.js'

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

function scriptedAdapter(steps: readonly ScriptStep[]): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    send(_request, adapterOptions): Promise<ModelResponse> {
      const current = steps[Math.min(step, steps.length - 1)] ?? {}
      step += 1
      const text = current.text ?? ''
      if (text.length > 0) adapterOptions.onDelta?.({ kind: 'output', text })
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

function hangingAdapter(): ModelAdapter {
  return {
    providerId: 'fake',
    send(_request, adapterOptions): Promise<ModelResponse> {
      return new Promise((_resolve, reject) => {
        adapterOptions.signal?.addEventListener(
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

let convoCounter = 0
function freshConversationId(): string {
  convoCounter += 1
  return `conv_${convoCounter}`
}

const opened: {
  server: Server
  host: HttpHost
  driver: StorageDriver
  clients: ConversationClient[]
  baseUrl: string
  conversationId: string
}[] = []

async function setup(over: Partial<HttpHostOptions> = {}): Promise<ConversationClient> {
  const driver = new SqliteDriver({ path: ':memory:' })
  const host = createHttpHost({
    driver,
    identity: insecureLocalDevIdentity({ tenantId: 't1', principal: 'usr_1' }),
    secretHashKey: SECRET_HASH_KEY,
    renderer: jsonRenderer,
    adapter: scriptedAdapter([{ text: 'hi there' }]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => NOW,
    pollIntervalMs: 15,
    ...over,
  })
  const server = createServer(host.requestListener)
  await new Promise<void>((resolve) => server.listen(0, resolve))

  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const conversationId = freshConversationId()
  const client = createConversationClient({
    baseUrl,
    conversationId,
  })
  opened.push({ server, host, driver, clients: [client], baseUrl, conversationId })
  return client
}

/** A brand-new client on the same conversation as the last `setup` — what a page reload gets. */
function openAnotherClient(): ConversationClient {
  const last = opened.at(-1)
  if (last === undefined) throw new Error('call setup first')
  const client = createConversationClient({
    baseUrl: last.baseUrl,
    conversationId: last.conversationId,
  })
  last.clients.push(client)
  return client
}

afterEach(async () => {
  const closing = opened.splice(0)
  await Promise.all(
    closing.map(async ({ server, host, driver, clients }) => {
      for (const client of clients) client.close()
      await host.close()
      await driver.close()
      // A fetch client keeps its socket open for 4 seconds after a response, and
      // server.close() waits for it. Closing the sockets first ends the test at once.
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }),
  )
})

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  intervalMs = 15,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling by design
    if (await check()) return
    if (Date.now() > deadline) throw new Error('timed out waiting for condition')
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling by design
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

function statesOf(client: ConversationClient): { states: ClientState[]; unsubscribe: () => void } {
  const states: ClientState[] = []
  const unsubscribe = client.subscribe((state) => {
    states.push(state)
  })
  return { states, unsubscribe }
}

describe('createConversationClient', () => {
  it('sending a message eventually shows the exchange on the current path', async () => {
    const client = await setup()
    await client.sendMessage('hello')

    // `messages` and `activeRun.finished` come from two independently
    // polled streams (conversation-scoped, run-scoped) — either can land
    // first. And the run finishing itself triggers one more reconnect
    // (back to conversation-only watching), which flips connectionStatus
    // to 'reconnecting' in that same tick — so wait for all three before
    // asserting on any of them.
    await waitFor(
      () =>
        client.getState().messages.length === 2 &&
        client.getState().activeRun?.finished === true &&
        client.getState().connectionStatus === 'live',
    )
    const state = client.getState()
    expect(state.messages[0]?.role).toBe('user')
    expect(state.messages[1]?.role).toBe('assistant')
    expect(state.activeRun?.finished).toBe(true)
    expect(state.connectionStatus).toBe('live')
  })

  it('sends an uploaded file with a message, and the user message shows it with its name', async () => {
    const client = await setup()
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
    const file = await client.uploadFile({ data: png, mediaType: 'image/png', name: 'cat.png' })
    // The whole upload answer goes in. Only uri, mediaType and name go on the wire.
    await client.sendMessage('what is this?', { files: [file] })
    await waitFor(() => client.getState().messages.length === 2)
    const parts = client.getState().messages[0]?.parts
    expect(parts?.[1]).toMatchObject({ kind: 'ref', uri: file.uri, name: 'cat.png' })
    const fetched = await client.fetchFile(file.uri)
    expect(new Uint8Array(await fetched.arrayBuffer())).toStrictEqual(png)
  })

  it('subscribers are notified as state changes', async () => {
    const client = await setup()
    const { states, unsubscribe } = statesOf(client)

    await client.sendMessage('hello')
    await waitFor(() => client.getState().messages.length === 2)

    expect(states.length).toBeGreaterThan(0)
    expect(states.at(-1)?.messages.length).toBe(2)
    unsubscribe()
  })

  it('a client-side tool pause shows up in pendingToolCalls, resolved by answerToolCall', async () => {
    const client = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })

    await client.sendMessage('please approve')
    await waitFor(() => client.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId)

    const paused = client.getState()
    expect(
      paused.pendingToolCalls.some((call) => call.toolCallId === APPROVE_CALL.toolCallId),
    ).toBe(true)

    await client.answerToolCall(APPROVE_CALL.toolCallId, { content: 'yes' })
    await waitFor(() => client.getState().activeRun?.finished === true)

    const finished = client.getState()
    expect(finished.activeRun?.pausedToolCallId).toBeUndefined()
    expect(finished.pendingToolCalls).toHaveLength(0)
  })

  const SEARCH: ReadOnlyTool = {
    name: 'search',
    description: 'Searches the notes',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: false,
  }
  const readOnly = (run: ToolHandler['run']): ToolHandler => ({ declaration: SEARCH, run })
  const effectful = (run: ToolHandler['run']): ToolHandler => ({
    declaration: {
      name: SEARCH.name,
      description: SEARCH.description,
      inputSchema: SEARCH.inputSchema,
      schemaVersion: SEARCH.schemaVersion,
      effectful: true,
      honorsIdempotencyKey: false,
    },
    run,
  })

  it.each([
    ['a read-only', readOnly],
    ['an effectful', effectful],
  ])('shows the progress of %s tool while it runs', async (_kind, handlerOf) => {
    const until = Promise.withResolvers<void>()
    // Reports once, right after the send that makes the client open a new
    // connection to watch the run.
    const handler = handlerOf(async (_args, { progress }) => {
      progress({ phase: 'reading', done: 1 })
      await until.promise
      return { content: 'two notes' }
    })
    const client = await setup({
      adapter: scriptedAdapter([
        { toolCalls: [{ ...APPROVE_CALL, name: 'search' }] },
        { text: 'found two' },
      ]),
      tools: toolRegistry([handler]),
      assembly: { budgetLimit: 100_000, tools: [handler.declaration] },
    })

    await client.sendMessage('find my notes')
    await waitFor(() => client.getState().pendingToolCalls[0]?.progress !== undefined)
    expect(client.getState().pendingToolCalls).toMatchObject([
      { name: 'search', status: 'started', progress: { phase: 'reading', done: 1 } },
    ])

    until.resolve()
    await waitFor(() => client.getState().activeRun?.finished === true)
    expect(client.getState().pendingToolCalls).toStrictEqual([])
  })

  it('shows what a hook says once before the first answer, until the answer arrives', async () => {
    const until = Promise.withResolvers<void>()
    const client = await setup({
      hooks: proposalHookRegistry([
        {
          id: 'load-notes',
          version: '1',
          // Speaks once, as the turn starts. The client is then opening a new
          // connection to watch the run, and has to keep what it heard before.
          run: async ({ progress }) => {
            progress({ label: 'Loading your notes' })
            await until.promise
          },
        },
      ]),
    })
    await waitFor(() => client.getState().connectionStatus === 'live')

    const watching = statesOf(client)
    await client.sendMessage('find my notes')
    // Live again, on the connection that watches the run.
    await waitFor(
      () =>
        watching.states.some((state) => state.connectionStatus === 'reconnecting') &&
        client.getState().connectionStatus === 'live' &&
        client.getState().activeRun?.progress !== undefined,
    )
    expect(client.getState().activeRun).toMatchObject({
      finished: false,
      progress: { label: 'Loading your notes' },
    })
    expect(client.getState().pendingToolCalls).toStrictEqual([])

    until.resolve()
    await waitFor(() => client.getState().messages.length === 2)
    expect(client.getState().activeRun).not.toHaveProperty('progress')
  })

  it('shows what a reply check says while it holds back the answer', async () => {
    const until = Promise.withResolvers<void>()
    const client = await setup({
      guardrails: [
        {
          id: 'links',
          version: '1',
          check: async ({ progress }) => {
            progress('Checking the links')
            await until.promise
            return { verdict: 'allow' }
          },
        },
      ],
    })
    await waitFor(() => client.getState().connectionStatus === 'live')
    await client.sendMessage('hello')
    await waitFor(() => client.getState().activeRun?.progress !== undefined)
    expect(client.getState().activeRun?.progress).toBe('Checking the links')
    expect(client.getState().streamingText).toBeUndefined()

    until.resolve()
    await waitFor(() => client.getState().activeRun?.finished === true)
    expect(client.getState().activeRun).not.toHaveProperty('progress')
  })

  it('a fresh client discovers an in-flight paused run from the conversation stream', async () => {
    const first = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    await first.sendMessage('please approve')
    await waitFor(() => first.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId)
    const startedRunId = first.getState().activeRun?.runId

    // A page reload: this client knows only the conversation id, not the run.
    // The `run.status.changed` markers on the conversation stream are what
    // let it find the paused run again.
    // Generous timeouts: this test runs two clients and a mid-test
    // reconnect, which is slow when the whole suite runs in parallel.
    const second = openAnotherClient()
    await waitFor(
      () => second.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId,
      10_000,
    )
    expect(second.getState().activeRun?.runId).toBe(startedRunId)
    await waitFor(
      () =>
        second
          .getState()
          .pendingToolCalls.some((call) => call.toolCallId === APPROVE_CALL.toolCallId),
      10_000,
    )

    // The adopted run is fully usable — the new client answers the call.
    await second.answerToolCall(APPROVE_CALL.toolCallId, { content: 'yes' })
    await waitFor(() => second.getState().activeRun?.finished === true, 10_000)
    await waitFor(() => first.getState().activeRun?.finished === true, 10_000)
  })

  it('keeps the call a run waits on through a dropped connection', async () => {
    const client = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    await client.sendMessage('please approve')
    await waitFor(() => client.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId)
    await waitFor(() => client.getState().connectionStatus === 'live')
    const before = client.getState().pendingToolCalls
    expect(before).toHaveLength(1)

    const { states } = statesOf(client)
    opened.at(-1)?.server.closeAllConnections()
    await waitFor(() => states.some((state) => state.connectionStatus === 'reconnecting'))
    await waitFor(() => client.getState().connectionStatus === 'live')
    for (const state of states) expect(state.pendingToolCalls).toStrictEqual(before)

    await client.answerToolCall(APPROVE_CALL.toolCallId, { content: 'yes' })
    await waitFor(() => client.getState().activeRun?.finished === true)
    expect(client.getState().pendingToolCalls).toHaveLength(0)
  })

  it('stops waiting when another tab answers the call', async () => {
    let step = 0
    const hang = hangingAdapter()
    const first = await setup({
      // The run is still working after the answer, so nothing but the answer
      // can be what ends the wait.
      adapter: {
        providerId: 'fake',
        send(request, options) {
          step += 1
          const model = step === 1 ? scriptedAdapter([{ toolCalls: [APPROVE_CALL] }]) : hang
          return model.send(request, options)
        },
      },
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    await first.sendMessage('please approve')
    const second = openAnotherClient()
    await waitFor(
      () => second.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId,
      10_000,
    )
    await waitFor(() => second.getState().pendingToolCalls.length === 1, 10_000)

    await second.answerToolCall(APPROVE_CALL.toolCallId, { content: 'yes' })
    await waitFor(() => first.getState().activeRun?.pausedToolCallId === undefined, 10_000)
    expect(first.getState().activeRun).toMatchObject({ finished: false, pausedFor: undefined })
  })

  it('stops a run that waits for the user, and takes the next message', async () => {
    const client = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'hello again' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    await client.sendMessage('please approve')
    await waitFor(() => client.getState().activeRun?.pausedToolCallId === APPROVE_CALL.toolCallId)

    expect(await client.cancelActiveRun()).toStrictEqual({ ok: true })
    await waitFor(() => client.getState().activeRun?.finished === true)
    expect(client.getState().activeRun?.pausedToolCallId).toBeUndefined()
    await waitFor(() => client.getState().pendingToolCalls.length === 0)
    // Pressing Stop again is harmless, because the run has ended.
    expect(await client.cancelActiveRun()).toStrictEqual({ ok: true })

    await waitFor(() => client.getState().messages.at(-1)?.role === 'tool')
    await client.sendMessage('something else')
    await waitFor(() => client.getState().messages.at(-1)?.role === 'assistant')
    expect(client.getState().messages.map((message) => message.role)).toStrictEqual([
      'user',
      'assistant',
      'tool',
      'user',
      'assistant',
    ])
  })

  it('says so when the host cannot stop a run that is still open', async () => {
    const client = await setup({ adapter: hangingAdapter() })
    await client.sendMessage('hello')
    const real = globalThis.fetch
    // A host on another machine is running it: this one has no such live run.
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
      input.endsWith('/cancel')
        ? Promise.resolve(Response.json({ error: 'not-running' }, { status: 404 }))
        : real(input, init),
    )
    try {
      await waitFor(async () => (await client.cancelActiveRun()).reason !== 'unknown')
      expect(await client.cancelActiveRun()).toStrictEqual({ ok: false, reason: 'not-running' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the client adopts the real head on a 409, so an immediate retry succeeds', async () => {
    // A hanging adapter, so the first run never appends its own reply and
    // moves the head again mid-test — this test is only about the 409/retry
    // path, not a race against the run's own progress.
    const client = await setup({ adapter: hangingAdapter() })
    // Two concurrent sends both claiming an empty conversation — the second
    // one to land gets a 409. The client's contract is: update its internal
    // head guess and rethrow, not silently resend the caller's text — so
    // the caller has to retry itself, but without touching node ids.
    const [first, second] = await Promise.allSettled([
      client.sendMessage('first'),
      client.sendMessage('second'),
    ])
    const results = [first, second]
    const rejected = results.find((result) => result.status === 'rejected')
    expect(rejected).toBeDefined()
    if (rejected?.status !== 'rejected') throw new Error('expected one send to be rejected')
    expect(rejected.reason).toBeInstanceOf(StaleHeadConflict)

    // Retrying the same text right away — no waiting for the run, no head
    // management by the caller — must succeed on the very next attempt.
    await client.sendMessage('second retry')
    await waitFor(() => client.getState().messages.filter((m) => m.role === 'user').length === 2)
  })

  it('a send after the run has fully completed uses the tree head, not a stale guess', async () => {
    const client = await setup()
    await client.sendMessage('first')
    await waitFor(() => client.getState().activeRun?.finished === true)

    await client.sendMessage('second')
    await waitFor(() => client.getState().messages.filter((m) => m.role === 'user').length === 2)
    expect(client.getState().messages.filter((m) => m.role === 'user').length).toBe(2)
  })

  it('cancelling an in-flight run is reflected in state', async () => {
    const client = await setup({ adapter: hangingAdapter() })
    await client.sendMessage('hello')
    await waitFor(() => client.getState().activeRun !== undefined)

    const result = await client.cancelActiveRun()
    expect(result.ok).toBe(true)
    await waitFor(() => client.getState().activeRun?.finished === true)
  })

  it('cancelling with no active run is a no-op success', async () => {
    const client = await setup()
    const result = await client.cancelActiveRun()
    expect(result).toEqual({ ok: true })
  })

  it('close() stops delivering further state updates', async () => {
    const client = await setup()
    const { states, unsubscribe } = statesOf(client)
    client.close()
    const countAtClose = states.length
    expect(client.getState().connectionStatus).toBe('closed')

    // Give any in-flight network activity a chance to (wrongly) land.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(states.length).toBe(countAtClose)
    unsubscribe()
  })
})

describe('createConversationClient — protocol version', () => {
  it('closes and says why when the host refuses its protocol version', async () => {
    const host = await startRefusingHost([2])
    const client = createConversationClient({ baseUrl: host.baseUrl, conversationId: 'c1' })
    try {
      await waitFor(() => client.getState().unsupportedProtocol !== undefined)
      const state = client.getState()
      expect(state.connectionStatus).toBe('closed')
      expect(state.unsupportedProtocol).toBeInstanceOf(UnsupportedProtocolError)
      expect(state.unsupportedProtocol?.outdated).toBe(true)
      await expect(client.sendMessage('hello')).rejects.toBeInstanceOf(UnsupportedProtocolError)
    } finally {
      client.close()
      await host.close()
    }
  })
})

describe('a conversation the host keeps this user out of', () => {
  it('stops reconnecting and says why', async () => {
    let asked = 0
    const host = await startHost({
      canAccess: () => {
        asked += 1
        return false
      },
    })
    const client = createConversationClient({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: IDENTITY_HEADERS,
    })
    try {
      await waitFor(() => client.getState().accessDenied !== undefined)
      expect(client.getState().connectionStatus).toBe('closed')
      expect(client.getState().accessDenied).toBeInstanceOf(AccessDeniedError)
      // Longer than two reconnect delays, so a client that kept trying shows.
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(asked).toBe(1)
      await expect(client.sendMessage('hello')).rejects.toBeInstanceOf(AccessDeniedError)
    } finally {
      client.close()
      await host.close()
    }
  })
})

describe('listConversations', () => {
  it('walks the list a page at a time', async () => {
    const host = await startHost()
    const clients = ['c1', 'c2', 'c3'].map((id) =>
      createConversationClient({
        baseUrl: host.baseUrl,
        conversationId: id,
        headers: IDENTITY_HEADERS,
      }),
    )
    try {
      for (const [index, client] of clients.entries()) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, for the order
        await waitFor(() => client.getState().connectionStatus === 'live')
        // oxlint-disable-next-line eslint/no-await-in-loop -- the same conversation
        await client.sendMessage(`note ${index + 1}`)
        // oxlint-disable-next-line eslint/no-await-in-loop -- the same conversation
        await waitFor(() => client.getState().activeRun?.finished === true)
      }
      const options = { baseUrl: `${host.baseUrl}/`, headers: () => IDENTITY_HEADERS, limit: 2 }
      const first = await listConversations(options)
      expect(first.conversations.map((row) => row.preview)).toStrictEqual(['note 3', 'note 2'])
      if (first.nextCursor === undefined) throw new Error('expected a second page')
      const second = await listConversations({ ...options, cursor: first.nextCursor })
      expect(second.conversations.map((row) => row.preview)).toStrictEqual(['note 1'])
      expect(second.nextCursor).toBeUndefined()
    } finally {
      for (const client of clients) client.close()
      await host.close()
    }
  })

  it('throws the refusal the host gave', async () => {
    const host = await startHost()
    try {
      await expect(listConversations({ baseUrl: host.baseUrl })).rejects.toMatchObject({
        status: 401,
      })
    } finally {
      await host.close()
    }
  })
})
