import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer.jsx'

const answer = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

// `head` takes no default: passing `undefined` explicitly is the case where
// the conversation is empty, and a default would swallow it.
function open(
  head: string | undefined,
  deleted = false,
  replyTo?: { readonly nodeId: string; readonly preview: string },
) {
  const onClearReply = vi.fn<() => void>()
  const result = render(() => (
    <Composer
      scope={{ conversationId: 'c1' }}
      head={head}
      deleted={deleted}
      replyTo={replyTo}
      onClearReply={onClearReply}
    />
  ))
  const box = result.container.querySelector('textarea')
  const form = result.container.querySelector('form')
  if (box === null || form === null) throw new Error('the composer did not render')
  return { ...result, box, form, onClearReply }
}

/** What the first request carried, read back without any narrowing by hand. */
function sent(): { readonly path: string; readonly body: unknown } {
  const call = vi.mocked(fetch).mock.calls[0]
  if (call === undefined) throw new Error('nothing was sent')
  const [input, init] = call
  const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const body = init?.body
  if (typeof body !== 'string') throw new Error('expected a JSON string body')
  return { path, body: JSON.parse(body) }
}

const trouble = (container: HTMLElement): string =>
  container.querySelector('.composer-trouble')?.textContent ?? ''

describe('Composer', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(202, { ok: true, runId: 'r1' }))),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('will not send nothing', () => {
    const { container } = open('n2')
    expect(container.querySelector('button')?.disabled).toBe(true)
  })

  it('sends what was typed, naming the message it follows', async () => {
    const { box, form } = open('n2')
    fireEvent.input(box, { target: { value: 'hello there' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().path).toBe('/conversations/c1/messages')
    expect(sent().body).toEqual({
      principal: 'devtools',
      text: 'hello there',
      expectedHeadNodeId: 'n2',
    })
  })

  it('claims an empty conversation with null, not by leaving the field out', async () => {
    const { box, form } = open(undefined)
    fireEvent.input(box, { target: { value: 'first words' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toMatchObject({ expectedHeadNodeId: null })
  })

  it('clears the box once the words have landed', async () => {
    const { box, form } = open('n2')
    fireEvent.input(box, { target: { value: 'hello' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(box.value).toBe('')
    })
  })

  it('grows the box to the height of what was typed', () => {
    const { box } = open('n2')
    // jsdom lays nothing out, so the text's height is set by hand.
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 120 })
    fireEvent.input(box, { target: { value: 'one\ntwo\nthree\nfour\nfive' } })
    expect(box.style.height).toBe('120px')
  })

  it('keeps the words when the head moved, so they can be sent again', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(answer(409, { error: 'stale-head' }))
    const { box, form, container } = open('n2')
    fireEvent.input(box, { target: { value: 'hello' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(trouble(container)).toContain('moved on')
    })
    expect(box.value).toBe('hello')
  })

  it('says plainly when the server has no model to answer with', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(answer(501, { error: 'no host configured' }))
    const { box, form, container } = open('n2')
    fireEvent.input(box, { target: { value: 'hello' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(trouble(container)).toContain('only read')
    })
  })

  it('will not let you type into a deleted conversation', () => {
    const { box } = open('n2', true)
    expect(box.disabled).toBe(true)
  })

  it('sends a reply as a fork, naming the earlier node and still guarding the head', async () => {
    const { box, form } = open('n2', false, { nodeId: 'n0', preview: 'first words' })
    fireEvent.input(box, { target: { value: 'a second line' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toEqual({
      principal: 'devtools',
      text: 'a second line',
      expectedHeadNodeId: 'n2',
      fork: { fromNodeId: 'n0', reason: 'fork' },
    })
  })

  it('clears the reply target once it has landed', async () => {
    const { box, form, onClearReply } = open('n2', false, { nodeId: 'n0', preview: 'first words' })
    fireEvent.input(box, { target: { value: 'a second line' } })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(onClearReply).toHaveBeenCalled()
    })
  })

  it('clears the reply target on cancel, without sending anything', () => {
    const { container, onClearReply } = open('n2', false, { nodeId: 'n0', preview: 'first words' })
    const cancel = container.querySelector('.composer-reply-banner button')
    if (cancel === null) throw new Error('no cancel button rendered')
    fireEvent.click(cancel)
    expect(onClearReply).toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
