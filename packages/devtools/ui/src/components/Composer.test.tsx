import { fireEvent, render } from '@solidjs/testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationAgent } from '../state.js'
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
  agent?: ConversationAgent,
) {
  const onClearReply = vi.fn<() => void>()
  const result = render(() => (
    <Composer
      scope={{ conversationId: 'c1' }}
      head={head}
      deleted={deleted}
      replyTo={replyTo}
      onClearReply={onClearReply}
      {...(agent === undefined ? {} : { agent })}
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

const skilled: ConversationAgent = {
  missing: false,
  skills: [
    { name: 'refund-help', description: 'Explains a refund.', argumentHint: '[order number]' },
    { name: 'packing-list', description: 'Writes a packing list.' },
  ],
}
const listed = (container: HTMLElement) =>
  [...container.querySelectorAll('.composer-skills li')].map((row) => row.textContent)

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

  it('lists the skills when a slash is typed, and narrows as the name grows', () => {
    const { container, box } = open('n2', false, undefined, skilled)
    expect(box.placeholder).toBe('Say something… Type / for skills.')
    expect(listed(container)).toEqual([])
    fireEvent.input(box, { target: { value: '/' } })
    expect(listed(container)).toEqual([
      '/refund-help [order number]Explains a refund.',
      '/packing-listWrites a packing list.',
    ])
    fireEvent.input(box, { target: { value: '/pa' } })
    expect(listed(container)).toEqual(['/packing-listWrites a packing list.'])
    // Past the name, the list is done.
    fireEvent.input(box, { target: { value: '/packing-list three days' } })
    expect(listed(container)).toEqual([])
    fireEvent.input(box, { target: { value: 'what does / mean?' } })
    expect(listed(container)).toEqual([])
  })

  it('picks a skill with the keys or the mouse, and sends nothing yet', () => {
    const { container, box } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/' } })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    expect(container.querySelector('[aria-selected="true"]')?.textContent).toContain('packing-list')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('/packing-list ')
    fireEvent.input(box, { target: { value: '/' } })
    const [first] = container.querySelectorAll('.composer-skills li')
    if (first === undefined) throw new Error('no list')
    fireEvent.mouseDown(first)
    expect(box.value).toBe('/refund-help ')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('picks the marked skill with Tab', () => {
    const { container, box } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/pa' } })
    fireEvent.keyDown(box, { key: 'Tab' })
    expect(box.value).toBe('/packing-list ')
    expect(listed(container)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('calls a skill on a branch from an earlier message', async () => {
    const { box, form } = open('n2', false, { nodeId: 'n0', preview: 'hello' }, skilled)
    fireEvent.input(box, { target: { value: '/refund-help order 12' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toEqual({
      principal: 'devtools',
      text: 'order 12',
      expectedHeadNodeId: 'n2',
      skill: 'refund-help',
      fork: { fromNodeId: 'n0', reason: 'fork' },
    })
  })

  it('shuts the list on Escape until the text changes', () => {
    const { container, box } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(listed(container)).toEqual([])
    fireEvent.input(box, { target: { value: '/r' } })
    expect(listed(container)).toHaveLength(1)
  })

  it('sends a typed call as the skill and its arguments', async () => {
    const { box, form } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/refund-help order 12' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toEqual({
      principal: 'devtools',
      text: 'order 12',
      expectedHeadNodeId: 'n2',
      skill: 'refund-help',
    })
  })

  it('sends a name typed in full on Enter, with no arguments', async () => {
    const { box } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/packing-list' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toMatchObject({ text: '', skill: 'packing-list' })
  })

  it('sends a slash that names no skill as an ordinary message', async () => {
    const { box, form } = open('n2', false, undefined, skilled)
    fireEvent.input(box, { target: { value: '/etc/hosts is empty' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toEqual({
      principal: 'devtools',
      text: '/etc/hosts is empty',
      expectedHeadNodeId: 'n2',
    })
  })

  it('names the agent it talks to, and sends the name only with the first message', async () => {
    const first = open(undefined, false, undefined, {
      missing: false,
      shown: 'weather',
      first: 'weather',
    })
    expect(first.box.placeholder).toBe('Say something to weather…')
    fireEvent.input(first.box, { target: { value: 'hello' } })
    fireEvent.submit(first.form)
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).toMatchObject({ agent: 'weather', expectedHeadNodeId: null })

    vi.mocked(fetch).mockClear()
    const later = open('n2', false, undefined, { missing: false, shown: 'weather' })
    fireEvent.input(later.box, { target: { value: 'hello' } })
    fireEvent.submit(later.form)
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalled()
    })
    expect(sent().body).not.toHaveProperty('agent')
  })

  it('takes no message when the agent is not in the config, and says which one', () => {
    const { box, form } = open('n2', false, undefined, { missing: true, shown: 'weather' })
    expect(box.disabled).toBe(true)
    expect(box.placeholder).toContain('the agent weather, which is not in the config')
    fireEvent.submit(form)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows why the server refused a message to another agent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(409, { ok: false, error: 'belongs to notes' }))),
    )
    const { box, form, container } = open('n2')
    fireEvent.input(box, { target: { value: 'hello' } })
    fireEvent.submit(form)
    await vi.waitFor(() => {
      expect(trouble(container)).toBe('belongs to notes')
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

/** Picks files in the hidden input, the way the browser does after the dialog. */
function pick(container: HTMLElement, files: readonly File[]): void {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]')
  if (input === null) throw new Error('no file input')
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  fireEvent.change(input)
}

const calls = () => vi.mocked(fetch).mock.calls

describe('Composer files', () => {
  const stored = {
    uri: 'blob:sha256:abc',
    mediaType: 'image/png',
    bytes: 8,
    hash: 'sha256:abc',
    name: 'cat.png',
  }

  afterEach(() => vi.unstubAllGlobals())

  it('uploads a picked file as the raw body, typed and named', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(201, stored))),
    )
    const { container } = open('n2')
    const file = new File([new Uint8Array([1, 2, 3])], 'cat.png', { type: 'image/png' })
    pick(container, [file])

    await vi.waitFor(() => {
      expect(container.querySelector('.composer-file')?.textContent).toContain('cat.png')
    })
    const [input, init] = calls()[0] ?? []
    expect(input).toBe('/conversations/c1/blobs?name=cat.png')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toEqual({ 'Content-Type': 'image/png' })
    expect(init?.body).toBe(file)
  })

  it('sends a message of files alone, naming each stored file', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(answer(201, stored))
        .mockResolvedValueOnce(answer(202, { ok: true, runId: 'r1' })),
    )
    const { container, form } = open('n2')
    pick(container, [new File([new Uint8Array([1])], 'cat.png', { type: 'image/png' })])
    await vi.waitFor(() => {
      expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
        false,
      )
    })
    fireEvent.submit(form)

    await vi.waitFor(() => {
      expect(calls()).toHaveLength(2)
    })
    const body = calls()[1]?.[1]?.body
    if (typeof body !== 'string') throw new Error('expected a JSON string body')
    expect(JSON.parse(body)).toEqual({
      principal: 'devtools',
      text: '',
      expectedHeadNodeId: 'n2',
      files: [{ uri: 'blob:sha256:abc', mediaType: 'image/png', name: 'cat.png' }],
    })
    await vi.waitFor(() => {
      expect(container.querySelector('.composer-file')).toBeNull()
    })
  })

  it('takes a file back off the message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(answer(201, stored))),
    )
    const { container } = open('n2')
    pick(container, [new File([new Uint8Array([1])], 'cat.png', { type: 'image/png' })])
    const remove = await vi.waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>('[aria-label="remove cat.png"]')
      if (button === null) throw new Error('not yet')
      return button
    })
    fireEvent.click(remove)
    expect(container.querySelector('.composer-file')).toBeNull()
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
  })

  it('says which kind of file the server refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(answer(415, { error: 'unsupported-media', mediaType: 'text/html' })),
      ),
    )
    const { container } = open('n2')
    pick(container, [new File(['<p>'], 'page.html', { type: 'text/html' })])
    await vi.waitFor(() => {
      expect(trouble(container)).toBe("text/html can't be sent to the model")
    })
    expect(container.querySelector('.composer-file')).toBeNull()
  })
})
