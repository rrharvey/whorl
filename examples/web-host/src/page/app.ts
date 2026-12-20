/**
 * The browser page: one conversation, rebuilt from the server's event stream.
 *
 * The conversation id lives in the address after `#`, so a reload or a second
 * tab shows the same conversation. The signed-in user is a demo name kept in
 * local storage, sent as a bearer token the placeholder resolver reads.
 * REPLACE that with your app's real sign-in.
 */

import { createConversationClient, type ClientState } from '@rrharvey/whorl/browser'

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

const client = createConversationClient({
  baseUrl: `${location.origin}/whorl`,
  conversationId: conversationIdFromAddress(),
  headers: () => ({ authorization: `Bearer ${demoUserName()}` }),
})

const messages = document.querySelector('#messages')
const status = document.querySelector('#status')
const streaming = document.querySelector('#streaming')
const form = document.querySelector('form')

/** The text a message shows: its visible inline parts. Redacted parts stay hidden. */
function textOf(message: ClientState['messages'][number]): string {
  return message.parts
    .map((part) => (part.kind === 'inline' && part.mediaType.startsWith('text/') ? part.data : ''))
    .join('')
}

function render(state: ClientState): void {
  if (status !== null) status.textContent = state.connectionStatus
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

client.subscribe(render)
render(client.getState())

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
