// @vitest-environment jsdom

/** The list hook, rendered into a DOM and talking to a real Whorl host. */

import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { createConversationClient } from '@rharvey/whorl/browser'
import { scriptedModel } from '@rharvey/whorl/testing'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeHosts, startHost, type TestHost } from './host.test-support.js'
import {
  useConversationList,
  type ConversationList,
  type ConversationListOptions,
} from './use-conversation-list.js'

const HEADERS = { authorization: 'Bearer ada' }

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  await closeHosts()
})

/** Sends one message to each conversation in turn, so the last named is the most recent. */
async function say(host: TestHost, ...ids: string[]): Promise<void> {
  for (const conversationId of ids) {
    const client = createConversationClient({
      baseUrl: host.baseUrl,
      conversationId,
      headers: HEADERS,
    })
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the order of the messages is the point
      await waitFor(() => expect(client.getState().connectionStatus).toBe('live'))
      // oxlint-disable-next-line eslint/no-await-in-loop
      await client.sendMessage(`about ${conversationId}`)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await waitFor(() => expect(client.getState().activeRun?.finished).toBe(true))
    } finally {
      client.close()
    }
  }
}

async function mount(options: ConversationListOptions, reactStrictMode = false) {
  const rendered = renderHook((props: ConversationListOptions) => useConversationList(props), {
    initialProps: options,
    reactStrictMode,
  })
  await waitFor(() => expect(rendered.result.current.loading).toBe(false))
  return rendered
}

const ids = (list: ConversationList) => list.conversations.map((row) => row.conversationId)

describe('useConversationList', () => {
  it('lists the conversations, most recent first, a page at a time', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1', 'c2', 'c3')
    const { result } = await mount({ baseUrl: host.baseUrl, headers: HEADERS, limit: 2 })
    expect(ids(result.current)).toEqual(['c3', 'c2'])
    expect(result.current.conversations[0]?.preview).toBe('about c3')
    expect(result.current.hasMore).toBe(true)

    await result.current.loadMore()
    await waitFor(() => expect(ids(result.current)).toEqual(['c3', 'c2', 'c1']))
    expect(result.current.hasMore).toBe(false)

    const asked = host.lists.length
    await result.current.loadMore()
    expect(host.lists).toHaveLength(asked)
  })

  it('refreshes every row it shows, and lists a moved conversation once', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1', 'c2', 'c3')
    const { result } = await mount({ baseUrl: host.baseUrl, headers: HEADERS, limit: 2 })
    await result.current.loadMore()
    await waitFor(() => expect(result.current.conversations).toHaveLength(3))

    await say(host, 'c1')
    await result.current.refresh()
    await waitFor(() => expect(ids(result.current)).toEqual(['c1', 'c3', 'c2']))
  })

  it('skips a row it already shows when a new conversation pushes it to the next page', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1', 'c2', 'c3')
    const { result } = await mount({ baseUrl: host.baseUrl, headers: HEADERS, limit: 2 })
    await say(host, 'c4')

    await result.current.loadMore()
    await waitFor(() => expect(result.current.hasMore).toBe(false))
    expect(ids(result.current)).toEqual(['c3', 'c2', 'c1'])
  })

  it('keeps asking when a page is empty and has more after it', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1')
    // A host answers this way once it has skipped 200 conversations the user may
    // not read. The cursor is past the newest row, so the next page starts with it.
    const nextCursor = String(Number.MAX_SAFE_INTEGER)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ conversations: [], nextCursor }),
    )
    const { result } = await mount({ baseUrl: host.baseUrl, headers: HEADERS })
    expect(host.lists).toEqual([`cursor=${nextCursor}`])
    expect(ids(result.current)).toEqual(['c1'])
  })

  it('keeps its rows when a request fails, and recovers on the next one', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1')
    const { result, rerender } = await mount({ baseUrl: host.baseUrl, headers: HEADERS })

    rerender({ baseUrl: host.baseUrl })
    await result.current.refresh()
    await waitFor(() => expect(result.current.error).toMatchObject({ status: 401 }))
    expect(ids(result.current)).toEqual(['c1'])
    expect(result.current.loading).toBe(false)

    rerender({ baseUrl: host.baseUrl, headers: HEADERS })
    await result.current.refresh()
    await waitFor(() => expect(result.current.error).toBeUndefined())
    expect(ids(result.current)).toEqual(['c1'])
  })

  it('does not ask again when only the headers object changes', async () => {
    const host = await startHost(scriptedModel())
    const { result, rerender } = await mount({ baseUrl: host.baseUrl, headers: { ...HEADERS } })
    const { refresh, loadMore } = result.current
    rerender({ baseUrl: host.baseUrl, headers: { ...HEADERS } })
    expect(host.lists).toHaveLength(1)
    expect(result.current.refresh).toBe(refresh)
    expect(result.current.loadMore).toBe(loadMore)
  })

  it('works under strict mode', async () => {
    const host = await startHost(scriptedModel())
    await say(host, 'c1')
    const { result } = await mount({ baseUrl: host.baseUrl, headers: HEADERS }, true)
    expect(ids(result.current)).toEqual(['c1'])
    expect(result.current.error).toBeUndefined()
  })

  it('renders on a server without asking the host', async () => {
    const host = await startHost(scriptedModel())
    function Page() {
      const list = useConversationList({ baseUrl: host.baseUrl, headers: HEADERS })
      return createElement('p', null, list.loading ? 'loading' : 'loaded')
    }
    expect(renderToString(createElement(Page))).toBe('<p>loading</p>')
    expect(host.lists).toEqual([])
  })
})
