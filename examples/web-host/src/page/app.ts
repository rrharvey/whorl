/**
 * The browser page: one conversation, rebuilt from the server's event stream,
 * and a list of the signed-in user's earlier ones.
 *
 * The conversation id lives in the address after `#`, so a reload or a second
 * tab shows the same conversation. The signed-in user is a demo name kept in
 * local storage, sent as a bearer token the placeholder resolver reads.
 * REPLACE that with your app's real sign-in.
 */

import {
  createConversationClient,
  listConversations,
  type ClientState,
  type ConversationListItem,
} from '@rharvey/whorl/browser'

function demoUserName(): string {
  const saved = localStorage.getItem('demo-user')
  if (saved !== null) return saved
  const name = `guest-${crypto.randomUUID().slice(0, 8)}`
  localStorage.setItem('demo-user', name)
  return name
}

function conversationIdFromAddress(): string {
  if (location.hash.length > 1) return decodeURIComponent(location.hash.slice(1))
  const id = `conv_${crypto.randomUUID()}`
  history.replaceState(null, '', `#${id}`)
  return id
}

const host = {
  baseUrl: `${location.origin}/whorl`,
  headers: () => ({ authorization: `Bearer ${demoUserName()}` }),
}
const conversationId = conversationIdFromAddress()
const client = createConversationClient({ ...host, conversationId })

const messages = document.querySelector('#messages')
const status = document.querySelector('#status')
const streaming = document.querySelector('#streaming')
const form = document.querySelector('form')
const earlier = document.querySelector('#earlier')
const more = document.querySelector<HTMLButtonElement>('#more')

/** The text a message shows: its visible inline parts. Redacted parts stay hidden. */
function textOf(message: ClientState['messages'][number]): string {
  return message.parts
    .map((part) => (part.kind === 'inline' && part.mediaType.startsWith('text/') ? part.data : ''))
    .join('')
}

function render(state: ClientState): void {
  if (status !== null) {
    status.textContent =
      state.accessDenied === undefined
        ? state.connectionStatus
        : 'This conversation belongs to someone else.'
  }
  if (streaming !== null) streaming.textContent = state.streamingText ?? ''
  if (messages === null) return
  messages.replaceChildren(
    ...state.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => {
        const line = document.createElement('p')
        line.className = message.role
        line.textContent = textOf(message)
        return line
      })
      .filter((line) => line.textContent !== ''),
  )
}

/** The list so far, by id, so a conversation that moved between two pages shows once. */
const listed = new Map<string, ConversationListItem>()
let nextCursor: string | undefined

/** Shows the first page of the list, or adds the next one below it. */
async function showConversations(which: 'first' | 'next'): Promise<void> {
  const cursor = which === 'next' ? nextCursor : undefined
  const page = await listConversations({ ...host, ...(cursor === undefined ? {} : { cursor }) })
  if (which === 'first') listed.clear()
  for (const row of page.conversations) listed.set(row.conversationId, row)
  nextCursor = page.nextCursor
  if (more !== null) more.hidden = nextCursor === undefined
  earlier?.replaceChildren(
    ...[...listed.values()].map((row) => {
      const item = document.createElement('li')
      const link = document.createElement('a')
      link.href = `#${encodeURIComponent(row.conversationId)}`
      link.textContent = row.preview ?? 'No text'
      if (row.conversationId === conversationId) link.setAttribute('aria-current', 'page')
      const when = document.createElement('time')
      when.dateTime = new Date(row.lastActivity).toISOString()
      when.textContent = new Date(row.lastActivity).toLocaleString()
      item.append(link, ' ', when)
      return item
    }),
  )
}

function refresh(which: 'first' | 'next'): void {
  showConversations(which).catch((error: unknown) => {
    console.error('could not list conversations', error)
  })
}

// A finished run changes the list: a new conversation joins it, or this one
// moves to the top.
let finishedRun: string | undefined
client.subscribe((state) => {
  render(state)
  const run = state.activeRun
  if (run?.finished !== true || run.runId === finishedRun) return
  finishedRun = run.runId
  refresh('first')
})
render(client.getState())
refresh('first')

more?.addEventListener('click', () => refresh('next'))
document.querySelector('#new')?.addEventListener('click', () => {
  location.hash = `conv_${crypto.randomUUID()}`
})
// The client is for one conversation, so opening another starts the page over.
addEventListener('hashchange', () => location.reload())

form?.addEventListener('submit', (event) => {
  event.preventDefault()
  const input = form.elements.namedItem('text')
  if (!(input instanceof HTMLInputElement) || input.value.trim() === '') return
  const text = input.value
  input.value = ''
  client.sendMessage(text).catch((error: unknown) => {
    if (status !== null) status.textContent = `could not send: ${String(error)}`
  })
})
