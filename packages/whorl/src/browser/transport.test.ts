import { createServer, type Server } from 'node:http'
import type { ToolCall } from '../conversation/index.js'
import { toolCallId } from '../events/index.js'
import {
  createHttpHost,
  IdentityRejectedError,
  insecureLocalDevIdentity,
  type HttpHost,
  type HttpHostOptions,
  type IdentityResolver,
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
import { ModelStreamError } from '../run/model.js'
import type { ToolDeclaration } from '../tools/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { startRefusingHost } from './protocol.test-support.js'
import {
  NoSuchRunError,
  OtherAgentError,
  RunNotRunningError,
  StaleHeadConflict,
  UnsupportedProtocolError,
  WhorlHttpError,
} from './types.js'
import { createTransport, type Transport } from './transport.js'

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

const opened: { server: Server; host: HttpHost; driver: StorageDriver }[] = []

async function setup(
  over: Partial<HttpHostOptions> = {},
): Promise<{ baseUrl: string; transport: Transport; conversationId: string }> {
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
  opened.push({ server, host, driver })

  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const conversationId = freshConversationId()
  const transport = createTransport({ baseUrl, conversationId })
  return { baseUrl, transport, conversationId }
}

afterEach(async () => {
  const closing = opened.splice(0)
  await Promise.all(
    closing.map(async ({ server, host, driver }) => {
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

describe('createTransport — REST methods', () => {
  it('sendMessage returns the accepted run/head/seq', async () => {
    const { transport } = await setup()
    const accepted = await transport.sendMessage({
      text: 'hello',
      expectedHeadNodeId: null,
    })
    expect(accepted.runId).toBeTypeOf('string')
    expect(accepted.head).toBeTypeOf('string')
  })

  it('sendMessage names its agent, and throws OtherAgentError for a conversation of another', async () => {
    const { baseUrl, conversationId } = await setup({ agent: 'weather' })
    const weather = createTransport({ baseUrl, conversationId, agent: 'weather' })
    const accepted = await weather.sendMessage({ text: 'rain?', expectedHeadNodeId: null })
    const notes = createTransport({ baseUrl, conversationId, agent: 'notes' })
    const refused = notes.sendMessage({ text: 'a note', expectedHeadNodeId: accepted.head })
    await expect(refused).rejects.toBeInstanceOf(OtherAgentError)
    await expect(refused).rejects.toMatchObject({ agent: 'weather' })
  })

  it('sendMessage throws StaleHeadConflict on a second empty-conversation claim', async () => {
    const { transport } = await setup()
    await transport.sendMessage({ text: 'first', expectedHeadNodeId: null })
    await expect(
      transport.sendMessage({ text: 'second', expectedHeadNodeId: null }),
    ).rejects.toBeInstanceOf(StaleHeadConflict)
  })

  it('cancelRun throws RunNotRunningError for a run that is not in flight', async () => {
    const { transport } = await setup()
    await expect(transport.cancelRun('run_never_started')).rejects.toBeInstanceOf(
      RunNotRunningError,
    )
  })

  it('getRunState throws NoSuchRunError for a run that never existed', async () => {
    const { transport } = await setup()
    await expect(transport.getRunState('run_never_started')).rejects.toBeInstanceOf(NoSuchRunError)
  })

  it('cancelRun aborts an in-flight run, and getRunState reports it finished', async () => {
    const { transport } = await setup({ adapter: hangingAdapter() })
    const accepted = await transport.sendMessage({
      text: 'hello',
      expectedHeadNodeId: null,
    })
    const cancelled = await transport.cancelRun(accepted.runId)
    expect(cancelled.runId).toBe(accepted.runId)
    await waitFor(async () => (await transport.getRunState(accepted.runId)).finished)
  })

  it('answerToolCall resumes a paused run', async () => {
    const { transport } = await setup({
      adapter: scriptedAdapter([{ toolCalls: [APPROVE_CALL] }, { text: 'approved, thanks' }]),
      assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    })
    const accepted = await transport.sendMessage({
      text: 'please approve',
      expectedHeadNodeId: null,
    })
    await waitFor(
      async () => (await transport.getRunState(accepted.runId)).pausedToolCallId !== null,
    )
    const paused = await transport.getRunState(accepted.runId)
    expect(paused.pausedToolCallId).toBe(APPROVE_CALL.toolCallId)

    await transport.answerToolCall(accepted.runId, {
      toolCallId: APPROVE_CALL.toolCallId,
      result: { content: 'yes' },
    })
    await waitFor(async () => (await transport.getRunState(accepted.runId)).finished)
    const finished = await transport.getRunState(accepted.runId)
    expect(finished.finished).toBe(true)
  })
})

describe('createTransport — subscribe', () => {
  it('delivers durable events and fires onCaughtUp', async () => {
    const { transport } = await setup()
    const accepted = await transport.sendMessage({
      text: 'hello',
      expectedHeadNodeId: null,
    })

    const events: string[] = []
    let caughtUp = false
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {
        caughtUp = true
      },
      onEvent(event) {
        events.push(event.type)
      },
      onError(error) {
        throw error instanceof Error ? error : new Error(String(error))
      },
    })
    sub.setRunId(accepted.runId)

    await waitFor(() => caughtUp && events.includes('run.completed'))
    expect(events.filter((type) => type === 'message.appended')).toHaveLength(2)
    sub.unsubscribe()
  })

  it('never delivers the same event twice within one subscription', async () => {
    const { transport } = await setup({
      adapter: scriptedAdapter([{ text: 'streamed answer' }]),
    })
    const seen = new Map<string, number>()
    let caughtUp = false
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {
        caughtUp = true
      },
      onEvent(event) {
        seen.set(event.id, (seen.get(event.id) ?? 0) + 1)
      },
    })

    const accepted = await transport.sendMessage({
      text: 'hello',
      expectedHeadNodeId: null,
    })
    sub.setRunId(accepted.runId)

    await waitFor(() => caughtUp && [...seen.keys()].some((id) => seen.get(id) !== undefined))
    await waitFor(() => Array.from(seen.values()).length > 0)
    // give any duplicate a chance to arrive before asserting
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const [id, count] of seen) expect(count, `event ${id} delivered ${count} times`).toBe(1)
    sub.unsubscribe()
  })

  it('a reconnect (forced via setRunId) does not re-deliver already-seen conversation events', async () => {
    const { transport } = await setup()
    const accepted = await transport.sendMessage({
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await waitFor(async () => (await transport.getRunState(accepted.runId)).finished)

    const messageAppendedCount = { value: 0 }
    let caughtUpCount = 0
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {
        caughtUpCount += 1
      },
      onEvent(event) {
        if (event.type === 'message.appended') messageAppendedCount.value += 1
      },
    })

    await waitFor(() => caughtUpCount >= 1 && messageAppendedCount.value === 2)

    // Force a reconnect by toggling the watched run — the conversation
    // cursor must be preserved across it, or these would double-count.
    // Each toggle must be allowed to actually reconnect before the next one
    // fires, or the second `setRunId` just overwrites the first before the
    // reconnect loop (which wakes up on a delay) ever sees it.
    sub.setRunId(accepted.runId)
    await waitFor(() => caughtUpCount >= 2)
    sub.setRunId(undefined)
    await waitFor(() => caughtUpCount >= 3)

    expect(messageAppendedCount.value).toBe(2)
    sub.unsubscribe()
  })
})

/** Accepts only `Bearer good`, the way a real resolver accepts only a valid token. */
const bearerOnly: IdentityResolver = ({ headers }) => {
  if (headers.get('authorization') !== 'Bearer good') throw new IdentityRejectedError(401)
  return { tenantId: 't1', principal: 'usr_1' }
}

describe('createTransport — headers', () => {
  it('sends the supplied headers on requests and on the stream', async () => {
    const { baseUrl, conversationId } = await setup({ identity: bearerOnly })
    let calls = 0
    const transport = createTransport({
      baseUrl,
      conversationId,
      headers: () => {
        calls += 1
        return { authorization: 'Bearer good' }
      },
    })

    const accepted = await transport.sendMessage({ text: 'hello', expectedHeadNodeId: null })
    let caughtUp = false
    const events: string[] = []
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {
        caughtUp = true
      },
      onEvent(event) {
        events.push(event.type)
      },
      onError(error) {
        throw error instanceof Error ? error : new Error(String(error))
      },
    })
    sub.setRunId(accepted.runId)
    await waitFor(() => caughtUp && events.includes('run.completed'))
    sub.unsubscribe()
    // Called per request, so a token refreshed between requests is picked up.
    expect(calls).toBeGreaterThanOrEqual(2)
  })

  it('surfaces a refused request and a refused stream as a 401', async () => {
    const { baseUrl, conversationId } = await setup({ identity: bearerOnly })
    const transport = createTransport({ baseUrl, conversationId })

    const sent = transport.sendMessage({ text: 'hello', expectedHeadNodeId: null })
    await expect(sent).rejects.toBeInstanceOf(WhorlHttpError)
    await expect(sent).rejects.toMatchObject({ status: 401 })

    const errors: unknown[] = []
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {},
      onEvent() {},
      onError(error) {
        errors.push(error)
      },
    })
    await waitFor(() => errors.length > 0)
    sub.unsubscribe()
    expect(errors[0]).toBeInstanceOf(WhorlHttpError)
    expect(errors[0]).toMatchObject({ status: 401 })
  })
})

describe('createTransport — protocol version', () => {
  it('names its version on every request and stream connection, over any supplied header', async () => {
    const seen: (string | null)[] = []
    const { baseUrl, conversationId } = await setup({
      identity: ({ headers }) => {
        seen.push(headers.get('whorl-protocol'))
        return { tenantId: 't1', principal: 'usr_1' }
      },
    })
    const transport = createTransport({
      baseUrl,
      conversationId,
      headers: { 'Whorl-Protocol': '99' },
    })

    const accepted = await transport.sendMessage({ text: 'hello', expectedHeadNodeId: null })
    let caughtUp = false
    const sub = transport.subscribe({
      onConnecting() {},
      onCaughtUp() {
        caughtUp = true
      },
      onEvent() {},
    })
    await waitFor(() => caughtUp)
    sub.unsubscribe()
    await transport.getRunState(accepted.runId)

    expect(seen.length).toBeGreaterThanOrEqual(3)
    expect(new Set(seen)).toStrictEqual(new Set(['1']))
  })

  it('throws UnsupportedProtocolError for a refused version, and stops the stream for good', async () => {
    const host = await startRefusingHost([2, 3])
    try {
      const transport = createTransport({ baseUrl: host.baseUrl, conversationId: 'c1' })

      const sent = transport.sendMessage({ text: 'hello', expectedHeadNodeId: null })
      await expect(sent).rejects.toBeInstanceOf(UnsupportedProtocolError)
      await expect(sent).rejects.toMatchObject({
        status: 406,
        protocol: 1,
        supported: [2, 3],
        outdated: true,
      })
      await expect(transport.cancelRun('run_1')).rejects.toBeInstanceOf(UnsupportedProtocolError)
      await expect(transport.getRunState('run_1')).rejects.toBeInstanceOf(UnsupportedProtocolError)

      const errors: unknown[] = []
      let connecting = 0
      const sub = transport.subscribe({
        onConnecting() {
          connecting += 1
        },
        onCaughtUp() {},
        onEvent() {},
        onError(error) {
          errors.push(error)
        },
      })
      await waitFor(() => errors.length > 0)
      // Several reconnect delays' worth, so a retry would have shown up.
      await new Promise((resolve) => setTimeout(resolve, 800))
      sub.unsubscribe()
      expect(connecting).toBe(1)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toBeInstanceOf(UnsupportedProtocolError)
      expect(host.requests.every((headers) => headers['whorl-protocol'] === '1')).toBe(true)
    } finally {
      await host.close()
    }
  })

  it('says the host is the one behind when it speaks only older versions', async () => {
    const host = await startRefusingHost([0])
    try {
      const transport = createTransport({ baseUrl: host.baseUrl, conversationId: 'c1' })
      await expect(
        transport.sendMessage({ text: 'hello', expectedHeadNodeId: null }),
      ).rejects.toMatchObject({ outdated: false, supported: [0] })
    } finally {
      await host.close()
    }
  })
})

describe('files', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  it('uploads a file, sends it with a message, and fetches it back', async () => {
    const { transport } = await setup()
    const file = await transport.uploadFile({
      data: new Blob([PNG], { type: 'image/png' }),
      mediaType: 'image/png',
      name: 'cat.png',
    })
    expect(file).toMatchObject({ mediaType: 'image/png', bytes: PNG.length, name: 'cat.png' })

    const accepted = await transport.sendMessage({
      text: 'what is this?',
      expectedHeadNodeId: null,
      files: [{ uri: file.uri, mediaType: file.mediaType, name: 'cat.png' }],
    })
    await waitFor(async () => (await transport.getRunState(accepted.runId)).finished)
    const fetched = await transport.fetchFile(file.uri)
    expect(fetched.type).toBe('image/png')
    expect(new Uint8Array(await fetched.arrayBuffer())).toStrictEqual(PNG)
  })

  it('fails with the status when the host refuses the type or the size', async () => {
    const { transport } = await setup({ uploads: { maxBytes: 4 } })
    await expect(
      transport.uploadFile({ data: new Uint8Array([1]), mediaType: 'text/html' }),
    ).rejects.toMatchObject({ status: 415 })
    await expect(transport.uploadFile({ data: PNG, mediaType: 'image/png' })).rejects.toMatchObject(
      {
        status: 413,
      },
    )
  })

  it('fails to fetch a file no message names', async () => {
    const { transport } = await setup()
    const file = await transport.uploadFile({ data: PNG, mediaType: 'image/png' })
    await expect(transport.fetchFile(file.uri)).rejects.toMatchObject({ status: 404 })
  })
})
