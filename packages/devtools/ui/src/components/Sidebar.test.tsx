/**
 * The sidebar names a conversation by what was said in it and says when it
 * last changed, so a person who just used the application can find that
 * conversation without reading ids. The tenant picker shows the host's label
 * when it gave one.
 */

import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  noteConversationChanged,
  pickedAgent,
  selectedTenant,
  setSelectedTenant,
  setServer,
} from '../state.js'
import { BACKGROUND_INTERVAL_MS } from '../background.js'
import { Sidebar } from './Sidebar.jsx'

const CONVERSATIONS = {
  matched: 2,
  conversations: [
    {
      conversationId: 'conv_named',
      streamCount: 2,
      runCount: 1,
      messageCount: 2,
      deleted: false,
      archived: false,
      lastActivity: Date.now() - 5 * 60_000,
      preview: 'what is for dinner',
    },
    {
      conversationId: 'conv_bare',
      streamCount: 1,
      runCount: 0,
      messageCount: 0,
      deleted: false,
      archived: true,
    },
  ],
}

const answer = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('Sidebar', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(CONVERSATIONS))),
    )
  })

  afterEach(() => {
    // A sidebar left mounted by an earlier test would also answer the shared
    // "conversation changed" signal and fetch again.
    cleanup()
    vi.unstubAllGlobals()
    setSelectedTenant(undefined)
    setServer(undefined)
    globalThis.localStorage.clear()
  })

  it('names a conversation by its first message and says when it last changed', async () => {
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()

    const items = [...container.querySelectorAll('.convo-item')]
    expect(items).toHaveLength(2)
    expect(items[0]?.querySelector('.convo-title')?.textContent).toBe('what is for dinner')
    expect(items[0]?.querySelector('.convo-title')?.getAttribute('title')).toBe('conv_named')
    expect(items[0]?.querySelector('.convo-meta')?.textContent).toContain('5 min ago')
    // Nothing was said in the second one, so its id is all there is to show.
    expect(items[1]?.querySelector('.convo-id')?.textContent).toBe('conv_bare')
    expect(items[1]?.querySelector('.convo-meta')?.textContent).not.toContain('ago')
  })

  it('shows the label the host gave each tenant in the picker', async () => {
    const tenants = [
      { tenantId: 't1', label: 'Acme Corp', lastActivity: 2 },
      { tenantId: 't2', lastActivity: 1 },
    ]
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={tenants} tenant="t1" />
    ))
    await settle()

    const options = [...container.querySelectorAll('.tenant-select option')]
    expect(options.map((option) => option.textContent)).toEqual(['Acme Corp · t1', 't2'])
    expect(container.querySelector<HTMLSelectElement>('.tenant-select')?.value).toBe('t1')
  })

  it("shows a lone tenant's label without a picker", async () => {
    const { container } = render(() => (
      <Sidebar
        route={{ view: 'home' }}
        tenants={[{ tenantId: 't1', label: 'Acme Corp' }]}
        tenant="t1"
      />
    ))
    await settle()

    expect(container.querySelector('.tenant-select')).toBeNull()
    expect(container.textContent).toContain('Acme Corp · t1')
  })

  it('asks for a tenant id when the database has none, then offers a new conversation', async () => {
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[]} tenant={selectedTenant()} />
    ))
    await settle()

    // Nothing to pick from, so there is no conversation form yet.
    expect(container.querySelector('input[placeholder="id (optional)"]')).toBeNull()
    const input = container.querySelector<HTMLInputElement>('.tenant-input')
    expect(input).not.toBeNull()

    fireEvent.input(input!, { target: { value: ' local ' } })
    fireEvent.submit(input!.closest('form')!)
    await settle()

    expect(selectedTenant()).toBe('local')
    expect(container.querySelector('input[placeholder="id (optional)"]')).not.toBeNull()
    expect(container.querySelector('.tenant-note')?.textContent).toContain('local')
    expect(fetch).toHaveBeenCalledWith('/conversations?tenant=local&limit=50')
  })

  it('lists a conversation that was just started without a reload', async () => {
    const fetched = vi.fn<() => Promise<Response>>(() =>
      Promise.resolve(answer({ conversations: [], matched: 0 })),
    )
    vi.stubGlobal('fetch', fetched)
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    expect(container.querySelectorAll('.convo-item')).toHaveLength(0)

    // The conversation screen says this when the first message lands.
    fetched.mockImplementation(() => Promise.resolve(answer(CONVERSATIONS)))
    noteConversationChanged()
    await settle()

    expect(fetched).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll('.convo-item')).toHaveLength(2)
  })

  it('lists a conversation an app started, and leaves the rows alone when nothing changed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const fetched = vi.fn<() => Promise<Response>>(() =>
        Promise.resolve(answer({ conversations: [], matched: 0 })),
      )
      vi.stubGlobal('fetch', fetched)
      const { container } = render(() => (
        <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
      ))
      await settle()
      expect(container.querySelectorAll('.convo-item')).toHaveLength(0)

      fetched.mockImplementation(() => Promise.resolve(answer(CONVERSATIONS)))
      vi.advanceTimersByTime(BACKGROUND_INTERVAL_MS)
      await settle()
      const row = container.querySelector('.convo-item')
      expect(row?.textContent).toContain('what is for dinner')

      // The same answer again draws nothing, so a click in progress still lands.
      vi.advanceTimersByTime(BACKGROUND_INTERVAL_MS)
      await settle()
      expect(fetched).toHaveBeenCalledTimes(3)
      expect(container.querySelector('.convo-item')).toBe(row)

      // A server that is restarting leaves the list on screen.
      fetched.mockImplementation(() => Promise.reject(new Error('connection refused')))
      vi.advanceTimersByTime(BACKGROUND_INTERVAL_MS)
      await settle()
      expect(fetched).toHaveBeenCalledTimes(4)
      expect(container.querySelector('.convo-item')).toBe(row)
    } finally {
      vi.useRealTimers()
    }
  })

  it('searches on the server once typing pauses, and Enter sends it at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { container } = render(() => (
        <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
      ))
      const box = container.querySelector<HTMLInputElement>('input[type="search"]')!
      fireEvent.input(box, { target: { value: 'din' } })
      fireEvent.input(box, { target: { value: 'dinner ' } })
      expect(fetch).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(300)
      expect(fetch).toHaveBeenLastCalledWith('/conversations?tenant=t1&q=dinner&limit=50')
      expect(fetch).toHaveBeenCalledTimes(2)

      fireEvent.input(box, { target: { value: 'lunch' } })
      fireEvent.keyDown(box, { key: 'Enter' })
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenLastCalledWith('/conversations?tenant=t1&q=lunch&limit=50')
      // The timer the typing set was cleared, so it does not ask a third time.
      await vi.advanceTimersByTimeAsync(300)
      expect(fetch).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks only for the last 30 days when that window is picked', async () => {
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    const picker = container.querySelector<HTMLSelectElement>('.window-select')!
    expect(picker.value).toBe('all')
    const before = Date.now()
    fireEvent.change(picker, { target: { value: '30d' } })
    await settle()

    const asked = vi.mocked(fetch).mock.lastCall?.[0]
    if (typeof asked !== 'string') throw new Error('expected a fetch by URL')
    const url = new URL(asked, 'http://localhost')
    const since = Number(url.searchParams.get('since'))
    expect(since).toBeGreaterThanOrEqual(before - 30 * 24 * 60 * 60 * 1000)
    expect(since).toBeLessThanOrEqual(Date.now() - 30 * 24 * 60 * 60 * 1000)
  })

  it('asks for archived conversations too once "Show archived" is ticked, and marks them', async () => {
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    const box = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(
      (input) => input.parentElement?.textContent?.includes('Show archived'),
    )
    expect(box?.checked).toBe(false)
    fireEvent.change(box!, { target: { checked: true } })
    await settle()

    expect(fetch).toHaveBeenLastCalledWith('/conversations?tenant=t1&archived=include&limit=50')
    const items = [...container.querySelectorAll('.convo-item')]
    expect(items[0]?.textContent).not.toContain('archived')
    expect(items[1]?.textContent).toContain('archived')
  })

  it('says how many matched, and Show more asks for the next 50', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer({ ...CONVERSATIONS, matched: 120 }))),
    )
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()

    expect(container.querySelector('.convo-count')?.textContent).toContain('2 of 120 shown')
    container.querySelector<HTMLButtonElement>('.show-more')?.click()
    await settle()
    expect(fetch).toHaveBeenLastCalledWith('/conversations?tenant=t1&limit=100')
  })

  it('starts a conversation under a made-up name when no id is typed', async () => {
    history.replaceState(null, '', '/')
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    const start = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Start',
    )
    expect(start?.hasAttribute('disabled')).toBe(false)
    start?.closest('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    expect(decodeURIComponent(location.hash)).toMatch(/^#\/c\/[a-z]+-[a-z]+-\d{4}$/)
  })

  it('warns when a typed id is already a conversation, and Open it continues it', async () => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input) =>
        Promise.resolve(
          (typeof input === 'string' ? input : '').startsWith('/conversations/conv_old')
            ? answer({ archived: true, deleted: false, branches: [], nodes: [{ nodeId: 'n1' }] })
            : answer(CONVERSATIONS),
        ),
      ),
    )
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    const box = container.querySelector<HTMLInputElement>('input[placeholder="id (optional)"]')!
    fireEvent.input(box, { target: { value: 'conv_old' } })
    box.closest('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()

    expect(location.hash).toBe('')
    const warning = container.querySelector('.id-taken')
    expect(warning?.textContent).toContain('conv_old is already a conversation, archived')
    ;[...container.querySelectorAll('button')].find((b) => b.textContent === 'Open it')?.click()
    expect(location.hash).toBe('#/c/conv_old')
    expect(container.querySelector('.id-taken')).toBeNull()
  })

  it('starts a typed id nobody has used', async () => {
    history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input) =>
        Promise.resolve(
          (typeof input === 'string' ? input : '').startsWith('/conversations/conv_new')
            ? answer({ archived: false, deleted: false, branches: [], nodes: [] })
            : answer(CONVERSATIONS),
        ),
      ),
    )
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    const box = container.querySelector<HTMLInputElement>('input[placeholder="id (optional)"]')!
    fireEvent.input(box, { target: { value: 'conv_new' } })
    box.closest('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    expect(location.hash).toBe('#/c/conv_new')
    expect(container.querySelector('.id-taken')).toBeNull()
  })

  it('says nothing about agents when the server runs one', async () => {
    setServer({ write: true, delete: true, agents: [{ name: 'notes', model: 'm' }] })
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()
    expect(container.querySelector('.agent-pick')).toBeNull()
    expect(container.querySelector('.agent-filter')).toBeNull()
    expect(container.querySelector('.convo-agent')).toBeNull()
  })

  it('picks the agent for a new conversation, names each row and filters to one agent', async () => {
    setServer({
      write: true,
      delete: true,
      agents: [
        { name: 'notes', model: 'm' },
        { name: 'weather', model: 'm' },
      ],
      defaultAgent: 'weather',
    })
    const [named, bare] = CONVERSATIONS.conversations
    const listing = {
      matched: 2,
      conversations: [{ ...named, agent: 'planner' }, bare],
      agents: ['notes', 'planner'],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(listing))),
    )
    const { container } = render(() => (
      <Sidebar route={{ view: 'home' }} tenants={[{ tenantId: 't1' }]} tenant="t1" />
    ))
    await settle()

    const pick = container.querySelector<HTMLSelectElement>('.agent-pick')!
    expect(pick.value).toBe('weather')
    fireEvent.change(pick, { target: { value: 'notes' } })
    expect(pickedAgent()).toBe('notes')

    expect([...container.querySelectorAll('.convo-agent')].map((each) => each.textContent)).toEqual(
      ['planner'],
    )
    // An agent that left the config still has conversations to find.
    const filter = container.querySelector<HTMLSelectElement>('.agent-filter')!
    expect([...filter.options].map((option) => option.textContent)).toEqual([
      'All agents',
      'notes',
      'weather',
      'planner',
    ])
    fireEvent.change(filter, { target: { value: 'planner' } })
    await settle()
    expect(fetch).toHaveBeenLastCalledWith('/conversations?tenant=t1&agent=planner&limit=50')
    expect(filter.value).toBe('planner')
  })

  it('folds to a strip that opens it again', () => {
    const toggled = vi.fn<() => void>()
    const { container } = render(() => (
      <Sidebar
        route={{ view: 'home' }}
        tenants={[{ tenantId: 't1' }]}
        tenant="t1"
        shut={true}
        onToggle={toggled}
      />
    ))
    expect(container.querySelector('.sidebar-shut')).not.toBeNull()
    expect(container.querySelector('.convo-list')).toBeNull()
    const open = container.querySelector<HTMLElement>('[aria-label="Show the conversations"]')
    open?.click()
    expect(toggled).toHaveBeenCalledTimes(1)
  })
})
