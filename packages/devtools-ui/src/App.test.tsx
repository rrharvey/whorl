/**
 * Which screen a route draws.
 *
 * The dispatch used to let anything that was not a run fall through to the
 * conversation, so `#/c/x/health` drew the conversation and said nothing about
 * it. The router's own tests could not catch that — they check what a hash
 * parses to, not what gets rendered — so the assertion belongs here.
 */

import { render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App.jsx'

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

  afterEach(() => vi.unstubAllGlobals())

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
})
