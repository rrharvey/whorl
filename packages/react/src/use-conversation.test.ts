// @vitest-environment jsdom

/**
 * The hook, rendered into a DOM and talking to a real Whorl host on a loopback
 * port. The model is scripted, so nothing here needs an API key.
 */

import { createServer, type Server } from 'node:http'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import {
  agentRunOptions,
  clientTool,
  defineAgent,
  tool,
  type AgentDefinition,
  type ModelProvider,
} from '@rharvey/whorl'
import type { ConversationClientOptions, RequestHeaders } from '@rharvey/whorl/browser'
import { createHttpHost, IdentityRejectedError, type HttpHost } from '@rharvey/whorl/http'
import { MemoryDriver } from '@rharvey/whorl/memory'
import { scriptedModel } from '@rharvey/whorl/testing'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { useConversation, type Conversation } from './use-conversation.js'

const HEADERS = { authorization: 'Bearer ada' }

interface TestHost {
  readonly baseUrl: string
  /** The conversation id of every stream request so far. */
  readonly streams: string[]
  /** The streams open right now. */
  readonly open: Set<string>
  /** The `authorization` header of every message sent. */
  readonly senders: (string | undefined)[]
  /** Cuts every connection, as a network drop would. */
  drop(): void
  close(): Promise<void>
}

const hosts: TestHost[] = []

const notes = (tools: AgentDefinition['tools'] = []): AgentDefinition =>
  defineAgent({ model: 'scripted-1', systemPrompt: 'Take notes.', tools })

async function startHost(provider: ModelProvider, agent = notes()): Promise<TestHost> {
  const driver = new MemoryDriver()
  const host: HttpHost = createHttpHost({
    ...agentRunOptions(agent, provider),
    driver,
    secretHashKey: { id: 'test', key: new Uint8Array(32).fill(7) },
    identity: ({ headers }) => {
      const name = headers.get('authorization')
      if (name === null) throw new IdentityRejectedError(401)
      return { tenantId: 't1', principal: 'usr_1' }
    },
  })
  const streams: string[] = []
  const open = new Set<string>()
  const senders: (string | undefined)[] = []
  const server: Server = createServer((request, response) => {
    const stream = /^\/conversations\/([^/]+)\/stream/.exec(request.url ?? '')?.[1]
    if (stream !== undefined) {
      const key = `${stream}#${streams.length}`
      streams.push(stream)
      open.add(key)
      response.on('close', () => open.delete(key))
    }
    if (request.url?.endsWith('/messages') === true) senders.push(request.headers.authorization)
    host.requestListener(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  const started: TestHost = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    streams,
    open,
    senders,
    drop: () => server.closeAllConnections(),
    async close() {
      server.closeAllConnections()
      await host.close()
      await driver.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
  hosts.push(started)
  return started
}

afterEach(async () => {
  cleanup()
  await Promise.all(hosts.splice(0).map((host) => host.close()))
})

/** Headers as a page writes them inline: a new function on every render. */
const inline =
  (name: string): RequestHeaders =>
  () => ({ authorization: `Bearer ${name}` })

/** Renders the hook and waits until it is connected. */
async function mount(options: ConversationClientOptions, reactStrictMode = false) {
  const rendered = renderHook((props: ConversationClientOptions) => useConversation(props), {
    initialProps: options,
    reactStrictMode,
  })
  await waitFor(() => expect(rendered.result.current.connectionStatus).toBe('live'))
  return rendered
}

function texts(conversation: Conversation): string[] {
  return conversation.messages.map((message) =>
    message.parts.map((part) => (part.kind === 'inline' ? part.data : '')).join(''),
  )
}

/** A model that waits for `stream` before it streams `text`, then for `finish` before it ends. */
function steppedModel(text: string) {
  const inner = scriptedModel({ text })
  const stream = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const provider: ModelProvider = {
    renderer: inner.renderer,
    adapter: {
      providerId: inner.adapter.providerId,
      async send(request, options) {
        await stream.promise
        const response = await inner.adapter.send(request, options)
        await finish.promise
        return response
      },
    },
  }
  return { provider, stream: () => stream.resolve(), finish: () => finish.resolve() }
}

describe('useConversation', () => {
  it('sends a message and renders the reply', async () => {
    const host = await startHost(scriptedModel({ text: 'Noted.' }))
    const { result } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })

    await result.current.sendMessage('buy oat milk')

    await waitFor(() => expect(texts(result.current)).toEqual(['buy oat milk', 'Noted.']))
    await waitFor(() => expect(result.current.activeRun?.finished).toBe(true))
  })

  it('renders the reply as it streams, before it is finished', async () => {
    const model = steppedModel('Noted.')
    const host = await startHost(model.provider)
    const { result } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })

    await result.current.sendMessage('buy oat milk')
    // The client reconnects to follow the run. Text streamed before then is not sent again.
    await waitFor(() => {
      expect(host.streams).toHaveLength(2)
      expect(result.current.connectionStatus).toBe('live')
      expect(texts(result.current)).toEqual(['buy oat milk'])
    })
    model.stream()
    await waitFor(() => expect(result.current.streamingText).toBe('Noted.'))
    expect(texts(result.current)).toEqual(['buy oat milk'])

    model.finish()
    await waitFor(() => expect(texts(result.current)).toEqual(['buy oat milk', 'Noted.']))
    expect(result.current.streamingText).toBeUndefined()
  })

  it('names the client-side tool that waits, and answers it', async () => {
    const pick = clientTool({
      name: 'pick_date',
      description: 'Asks the user for a date.',
      inputSchema: { type: 'object', properties: {} },
    })
    const host = await startHost(
      scriptedModel([{ calls: [{ name: 'pick_date', arguments: {} }] }, { text: 'Friday it is.' }]),
      notes([pick]),
    )
    const { result } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })
    expect(result.current.pausedToolCall).toBeUndefined()

    await result.current.sendMessage('remind me')
    await waitFor(() => expect(result.current.pausedToolCall?.name).toBe('pick_date'))
    const paused = result.current.pausedToolCall
    expect(paused?.waitingFor).toBe('result')

    if (paused !== undefined) {
      await result.current.answerToolCall(paused.toolCallId, { content: 'Friday' })
    }
    await waitFor(() => expect(texts(result.current).at(-1)).toBe('Friday it is.'))
    expect(result.current.pausedToolCall).toBeUndefined()
  })

  it('still names the call that waits for approval after the connection drops', async () => {
    let deleted = 0
    const remove = tool({
      name: 'delete_note',
      description: 'Deletes a note.',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      needsApproval: true,
      run: () => {
        deleted += 1
        return 'Deleted.'
      },
    })
    const host = await startHost(
      scriptedModel([
        { calls: [{ name: 'delete_note', arguments: { title: 'shopping' } }] },
        { text: 'Done.' },
      ]),
      notes([remove]),
    )
    const { result } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })
    await result.current.sendMessage('delete my shopping note')
    await waitFor(() => expect(result.current.pausedToolCall?.name).toBe('delete_note'))

    const before = host.streams.length
    host.drop()
    await waitFor(() => expect(host.streams.length).toBeGreaterThan(before))
    await waitFor(() => {
      expect(result.current.connectionStatus).toBe('live')
      expect(host.open.size).toBe(1)
    })
    // The connection's own list of calls starts empty again. The hook does not rely on it.
    expect(result.current.pendingToolCalls).toEqual([])
    const paused = result.current.pausedToolCall
    expect(paused).toMatchObject({ name: 'delete_note', waitingFor: 'approval' })
    expect(deleted).toBe(0)

    if (paused !== undefined) {
      await result.current.decideToolCall(paused.toolCallId, { approved: true })
    }
    await waitFor(() => expect(texts(result.current).at(-1)).toBe('Done.'))
    expect(deleted).toBe(1)
  })

  it('moves to another conversation when the id changes, and closes the first', async () => {
    const host = await startHost(scriptedModel({ text: 'Noted.' }))
    const options = { baseUrl: host.baseUrl, headers: HEADERS }
    const { result, rerender } = await mount({ ...options, conversationId: 'c1' })
    await result.current.sendMessage('in the first')
    await waitFor(() => expect(texts(result.current)).toEqual(['in the first', 'Noted.']))

    rerender({ ...options, conversationId: 'c2' })
    expect(result.current.messages).toEqual([])
    await waitFor(() => expect(result.current.connectionStatus).toBe('live'))
    expect(result.current.messages).toEqual([])
    await waitFor(() => expect(Array.from(host.open, (key) => key.split('#')[0])).toEqual(['c2']))

    await result.current.sendMessage('in the second')
    await waitFor(() => expect(texts(result.current)).toEqual(['in the second', 'Noted.']))
  })

  it('closes the connection when the component unmounts', async () => {
    const host = await startHost(scriptedModel())
    const { unmount } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })
    expect(host.open.size).toBe(1)

    unmount()
    await waitFor(() => expect(host.open.size).toBe(0))
  })

  it('works under strict mode, and leaves one connection open', async () => {
    const host = await startHost(scriptedModel({ text: 'Noted.' }))
    const { result } = await mount(
      { baseUrl: host.baseUrl, conversationId: 'c1', headers: HEADERS },
      true,
    )
    await result.current.sendMessage('hello')
    await waitFor(() => expect(texts(result.current)).toEqual(['hello', 'Noted.']))
    await waitFor(() => expect(result.current.activeRun?.finished).toBe(true))
    await waitFor(() => expect(host.open.size).toBe(1))
  })

  it('sends the latest headers without reconnecting when they change', async () => {
    const host = await startHost(scriptedModel())
    const options = { baseUrl: host.baseUrl, conversationId: 'c1' }
    const { result, rerender } = await mount({ ...options, headers: inline('old') })

    rerender({ ...options, headers: inline('new') })
    expect(host.streams).toHaveLength(1)
    expect(result.current.connectionStatus).toBe('live')

    await result.current.sendMessage('hello')
    expect(host.senders).toEqual(['Bearer new'])
  })

  it('keeps its functions and its finished messages the same across updates', async () => {
    const host = await startHost(scriptedModel({ text: 'Noted.' }))
    const { result } = await mount({
      baseUrl: host.baseUrl,
      conversationId: 'c1',
      headers: HEADERS,
    })
    const { sendMessage } = result.current
    await sendMessage('one')
    await waitFor(() => expect(result.current.messages).toHaveLength(2))
    await waitFor(() => expect(result.current.activeRun?.finished).toBe(true))
    const [first] = result.current.messages

    await sendMessage('two')
    await waitFor(() => expect(result.current.messages).toHaveLength(4))
    expect(result.current.sendMessage).toBe(sendMessage)
    expect(result.current.messages[0]).toBe(first)
  })

  it('renders on a server without connecting, and refuses to send from there', async () => {
    const host = await startHost(scriptedModel())
    let seen: Conversation | undefined
    function Page() {
      seen = useConversation({ baseUrl: host.baseUrl, conversationId: 'c1', headers: HEADERS })
      return createElement('p', null, seen.connectionStatus)
    }

    expect(renderToString(createElement(Page))).toBe('<p>connecting</p>')
    await expect(seen?.sendMessage('hello')).rejects.toThrow('not connected yet')
    expect(host.streams).toEqual([])
  })
})
