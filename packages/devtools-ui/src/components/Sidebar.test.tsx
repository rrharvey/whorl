/**
 * The sidebar names a conversation by what was said in it and says when it
 * last changed, so a person who just used the application can find that
 * conversation without reading ids. The tenant picker shows the host's label
 * when it gave one.
 */

import { render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSelectedTenant } from '../state.js'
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
})
