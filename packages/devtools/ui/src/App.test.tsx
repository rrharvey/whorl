/**
 * Which screen a route draws.
 *
 * The dispatch used to let anything that was not a run fall through to the
 * conversation, so `#/c/x/health` drew the conversation and said nothing about
 * it. The router's own tests could not catch that — they check what a hash
 * parses to, not what gets rendered — so the assertion belongs here.
 */

import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.jsx'
import { BACKGROUND_INTERVAL_MS } from './background.js'
import { setServer } from './state.js'

const TENANTS = { tenants: [{ tenantId: 't1' }] }

const answer = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

/** Lets the tenant fetch land, since every route but home waits behind it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function at(hash: string) {
  history.replaceState(null, '', hash)
  return render(() => <App />)
}

describe('route dispatch', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(TENANTS))),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setServer(undefined)
    globalThis.localStorage.clear()
  })

  it('says there is no health screen rather than quietly drawing the conversation', async () => {
    const { container } = at('#/c/c1/health')
    await settle()

    expect(container.textContent).toContain('no separate health screen')
    expect(container.querySelector('.stream')).toBeNull()
  })

  it('draws the conversation for a conversation route', async () => {
    const { container } = at('#/c/c1')
    await settle()

    expect(container.textContent).not.toContain('no separate health screen')
  })

  it('asks for a tenant before drawing a conversation on a database with none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer({ tenants: [] }))),
    )
    const { container } = at('#/c/c1')
    await settle()

    expect(container.querySelector('.main')?.textContent).toContain('Name one in the sidebar')
    expect(container.querySelector('.tenant-input')).not.toBeNull()
  })

  it('finds the first tenant when an app writes to an empty database', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const fetched = vi.fn<() => Promise<Response>>(() => Promise.resolve(answer({ tenants: [] })))
      vi.stubGlobal('fetch', fetched)
      const { container } = at('#/')
      await settle()
      expect(container.querySelector('.tenant-input')).not.toBeNull()

      fetched.mockImplementation(() =>
        Promise.resolve(answer({ ...TENANTS, conversations: [], matched: 0 })),
      )
      vi.advanceTimersByTime(BACKGROUND_INTERVAL_MS)
      await settle()
      expect(container.querySelector('.tenant-input')).toBeNull()
      expect(container.querySelector('input[placeholder="id (optional)"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the picked agent on a new conversation, and sends it with the first message', async () => {
    const posted: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>((input, init) => {
        const path = typeof input === 'string' ? input : ''
        if (typeof init?.body === 'string') posted.push(JSON.parse(init.body))
        if (path.startsWith('/capabilities'))
          return Promise.resolve(
            answer({
              write: true,
              delete: true,
              agents: [
                { name: 'notes', model: 'm' },
                { name: 'weather', model: 'm' },
              ],
              defaultAgent: 'notes',
            }),
          )
        if (path.startsWith('/health')) return Promise.resolve(new Response('{}', { status: 500 }))
        if (path.startsWith('/tenants')) return Promise.resolve(answer(TENANTS))
        if (path.includes('/events'))
          return Promise.resolve(answer({ events: [], runs: [], calls: [], metrics: {} }))
        if (path.startsWith('/conversations/c1'))
          return Promise.resolve(
            answer({ deleted: false, archived: false, branches: [], nodes: [] }),
          )
        return Promise.resolve(answer({ conversations: [], matched: 0, agents: [] }))
      }),
    )
    const { container } = at('#/c/c1')
    await vi.waitFor(() => {
      expect(container.querySelector('.page-agent')?.textContent).toBe('agent notes')
    })
    // Changing the pick before anything is said changes who will answer.
    fireEvent.change(container.querySelector('.agent-pick')!, { target: { value: 'weather' } })
    expect(container.querySelector('.page-agent')?.textContent).toBe('agent weather')

    const box = container.querySelector<HTMLTextAreaElement>('.composer textarea')!
    fireEvent.input(box, { target: { value: 'hello' } })
    fireEvent.submit(box.closest('form')!)
    await vi.waitFor(() => {
      expect(posted).toMatchObject([{ text: 'hello', agent: 'weather' }])
    })
  })
})
