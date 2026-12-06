/**
 * The sidebar names a conversation by what was said in it and says when it
 * last changed, so a person who just used the application can find that
 * conversation without reading ids. The tenant picker shows the host's label
 * when it gave one.
 */

import { cleanup, fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteConversationChanged, selectedTenant, setSelectedTenant } from '../state.js'
import { Sidebar } from './Sidebar.jsx'

const CONVERSATIONS = {
  conversations: [
    {
      conversationId: 'conv_named',
      streamCount: 2,
      runCount: 1,
      messageCount: 2,
      deleted: false,
      lastActivity: Date.now() - 5 * 60_000,
      preview: 'what is for dinner',
    },
    { conversationId: 'conv_bare', streamCount: 1, runCount: 0, messageCount: 0, deleted: false },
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
    expect(fetch).toHaveBeenCalledWith('/conversations?tenant=local')
  })

  it('lists a conversation that was just started without a reload', async () => {
    const fetched = vi.fn<() => Promise<Response>>(() =>
      Promise.resolve(answer({ conversations: [] })),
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
    expect(decodeURIComponent(location.hash)).toMatch(/^#\/c\/[a-z]+-[a-z]+-\d{4}$/)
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
