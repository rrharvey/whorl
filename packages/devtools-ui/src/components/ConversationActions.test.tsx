/**
 * The header's Archive button asks the server and waits for the change to
 * arrive the way every other change does, as an event on the conversation.
 */

import { cleanup, render } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConversationActions } from './ConversationActions.jsx'

const SCOPE = { tenant: 't1', conversationId: 'conv_1' }

const answer = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const buttonNamed = (container: HTMLElement, name: string): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === name)

describe('ConversationActions', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('archives as the dev tools, and offers Unarchive once archived', async () => {
    const fetched = vi.fn<typeof fetch>(() =>
      Promise.resolve(answer(200, { ok: true, archived: true, changed: true })),
    )
    vi.stubGlobal('fetch', fetched)
    const { container } = render(() => (
      <ConversationActions scope={SCOPE} archived={false} deleted={false} empty={false} />
    ))
    buttonNamed(container, 'Archive')?.click()
    await settle()

    expect(fetched).toHaveBeenCalledWith('/conversations/conv_1/archive?tenant=t1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principal: 'devtools' }),
    })
    cleanup()

    const archived = render(() => (
      <ConversationActions scope={SCOPE} archived={true} deleted={false} empty={false} />
    ))
    expect(archived.container.textContent).toContain('archived')
    expect(buttonNamed(archived.container, 'Unarchive')).toBeDefined()
  })

  it('offers nothing on a deleted or empty conversation', () => {
    const deleted = render(() => (
      <ConversationActions scope={SCOPE} archived={false} deleted={true} empty={false} />
    ))
    expect(deleted.container.querySelector('button')).toBeNull()
    cleanup()
    const empty = render(() => (
      <ConversationActions scope={SCOPE} archived={false} deleted={false} empty={true} />
    ))
    expect(empty.container.querySelector('button')).toBeNull()
  })

  it('says what went wrong when the server refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(() => Promise.resolve(answer(501, { error: 'no host configured' }))),
    )
    const { container } = render(() => (
      <ConversationActions scope={SCOPE} archived={false} deleted={false} empty={false} />
    ))
    buttonNamed(container, 'Archive')?.click()
    await settle()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('no host configured')
  })
})
