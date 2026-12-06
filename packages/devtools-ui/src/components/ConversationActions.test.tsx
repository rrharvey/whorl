/**
 * The header's Archive and Delete buttons ask the server and wait for the
 * change to arrive the way every other change does, as an event on the
 * conversation. Delete shows only when the server says it can delete, and asks
 * first.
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

/** A server that can delete when `canDelete`, answering each POST with `posted`. */
function server(canDelete: boolean, posted: (url: string) => Response) {
  const fetched = vi.fn<typeof fetch>((input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url === '/capabilities') {
      return Promise.resolve(answer(200, { write: true, delete: canDelete }))
    }
    return Promise.resolve(posted(url))
  })
  vi.stubGlobal('fetch', fetched)
  return fetched
}

const actions = (overrides: Partial<Parameters<typeof ConversationActions>[0]> = {}) =>
  render(() => (
    <ConversationActions
      scope={SCOPE}
      title="what is for dinner"
      archived={false}
      deleted={false}
      empty={false}
      {...overrides}
    />
  ))

describe('ConversationActions', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('archives as the dev tools, and offers Unarchive once archived', async () => {
    const fetched = server(false, () => answer(200, { ok: true, archived: true, changed: true }))
    const { container } = actions()
    buttonNamed(container, 'Archive')?.click()
    await settle()

    expect(fetched).toHaveBeenCalledWith('/conversations/conv_1/archive?tenant=t1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principal: 'devtools' }),
    })
    cleanup()

    const archived = actions({ archived: true })
    expect(archived.container.textContent).toContain('archived')
    expect(buttonNamed(archived.container, 'Unarchive')).toBeDefined()
  })

  it('offers nothing on an empty conversation, and only Delete on a deleted one', async () => {
    server(true, () => answer(500, {}))
    const empty = actions({ empty: true })
    await settle()
    expect(empty.container.querySelector('button')).toBeNull()
    cleanup()

    const deleted = actions({ deleted: true })
    await settle()
    expect(buttonNamed(deleted.container, 'Archive')).toBeUndefined()
    expect(buttonNamed(deleted.container, 'Finish erasing')).toBeDefined()
  })

  it('hides Delete when the server cannot delete', async () => {
    server(false, () => answer(500, {}))
    const { container } = actions()
    await settle()
    expect(buttonNamed(container, 'Archive')).toBeDefined()
    expect(buttonNamed(container, 'Delete')).toBeUndefined()
  })

  it('asks before it deletes, naming the conversation, then goes home', async () => {
    history.replaceState(null, '', '/#/c/conv_1')
    const fetched = server(true, () => answer(200, { ok: true, destroyed: true }))
    const { container } = actions()
    await settle()

    buttonNamed(container, 'Delete')?.click()
    await settle()
    const confirm = container.querySelector('[role="alertdialog"]')
    expect(confirm?.textContent).toContain('“what is for dinner”')
    expect(confirm?.textContent).toContain('cannot be undone')
    // Nothing is sent until the confirm says so.
    expect(fetched).toHaveBeenCalledTimes(1)

    buttonNamed(container, 'Delete for good')?.click()
    await settle()
    expect(fetched).toHaveBeenLastCalledWith('/conversations/conv_1/delete?tenant=t1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principal: 'devtools' }),
    })
    expect(location.hash).toBe('#/')
  })

  it('says which readers it waits on when it could not erase yet', async () => {
    server(true, () => answer(200, { ok: true, destroyed: false, waitingOn: ['audit'] }))
    const { container } = actions()
    await settle()
    buttonNamed(container, 'Delete')?.click()
    buttonNamed(container, 'Delete for good')?.click()
    await settle()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Erasing once audit catches up',
    )
    expect(container.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it('Cancel closes the confirm and sends nothing', async () => {
    const fetched = server(true, () => answer(200, { ok: true, destroyed: true }))
    const { container } = actions()
    await settle()
    buttonNamed(container, 'Delete')?.click()
    buttonNamed(container, 'Cancel')?.click()
    await settle()
    expect(container.querySelector('[role="alertdialog"]')).toBeNull()
    expect(fetched).toHaveBeenCalledTimes(1)
  })

  it('says what went wrong when the server refuses', async () => {
    server(false, () => answer(501, { error: 'no host configured' }))
    const { container } = actions()
    buttonNamed(container, 'Archive')?.click()
    await settle()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('no host configured')
  })
})
