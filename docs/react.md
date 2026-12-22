# Using Whorl from React

<!-- covers: packages/react/src/** packages/whorl/src/browser/client.ts -->

`useConversation` puts a Whorl [conversation](./glossary.md#conversation) in a React
component. Give it the address of your [HTTP host](./hosting.md) and a conversation id. It
returns the messages, the answer as it streams in, and the functions that send a message,
upload a file, stop a [run](./glossary.md#run) and answer a tool call. The component
renders again whenever any of that changes. `useConversationList` loads the signed-in user's
past conversations, for the list beside the chat. The hooks live in their own package,
`@rharvey/whorl-react`, so an app without React never installs React.

`useConversation` connects when the component mounts and disconnects when it unmounts. Everything
it shows comes from the server's log, so a page reload or a second tab rebuilds the same
conversation, and a dropped connection picks up where it stopped. You keep no copy of the
messages in your own state.

The hooks draw nothing. You write the markup, and the examples below are a starting point
to copy. They are a thin layer over the browser client that
[`hosting.md`](./hosting.md#the-browser-client) describes, so everything that page says
about the state and the errors holds here too.

Read this page to build a chat page with a history list, to answer a tool that waits for the user, and to
learn what to watch for with sign-in, server rendering and long conversations. You need a
running host first. [`examples/web-host`](../examples/web-host) is one you can copy, and
it answers from a scripted model, so you can build the page before you have an API key.

## A chat page

```sh
pnpm add @rharvey/whorl @rharvey/whorl-react
```

The hooks work with React 18 and later.

```tsx
import { useState } from 'react'
import { useConversation, type Conversation } from '@rharvey/whorl-react'

export function Chat({ conversationId, token }: { conversationId: string; token: string }) {
  const chat = useConversation({
    baseUrl: '/whorl',
    conversationId,
    headers: { authorization: `Bearer ${token}` },
  })
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const running = chat.activeRun !== undefined && !chat.activeRun.finished

  async function send() {
    try {
      await chat.sendMessage(draft)
      setDraft('')
      setError('')
    } catch {
      setError('That did not send. Try again.')
    }
  }

  return (
    <section>
      {chat.messages.map((message) => (
        <Message key={message.nodeId} message={message} />
      ))}
      {chat.streamingText !== undefined && <p>{chat.streamingText}</p>}
      {error !== '' && <p role="alert">{error}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <input
          aria-label="Message"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button disabled={chat.connectionStatus !== 'live' || running || draft === ''}>Send</button>
        {running && (
          <button type="button" onClick={() => void chat.cancelActiveRun()}>
            Stop
          </button>
        )}
      </form>
    </section>
  )
}

function Message({ message }: { message: Conversation['messages'][number] }) {
  const text = message.parts
    .map((part) => (part.kind === 'inline' && part.mediaType.startsWith('text/') ? part.data : ''))
    .join('')
  if (text === '' || (message.role !== 'user' && message.role !== 'assistant')) return null
  return <p className={message.role}>{text}</p>
}
```

- **Wait for `live` before you send.** Until then the hook may not have the latest message
  yet, and the host refuses a message that does not follow the latest one with a
  `StaleHeadConflict`.
- **`sendMessage` settles when the host has saved the message**, not when the answer is
  done. The answer arrives through `streamingText` and then `messages`.
- **`cancelActiveRun` stops a run that is working or waiting for the user.** A call that
  waited gets an error result and never runs, and the next message can follow. It answers
  `ok: false` when the host could not stop the run, so tell the user when it does.
- **A new conversation needs no setup call.** Make up an id, such as
  `crypto.randomUUID()`, and the first message starts it. Keep the id in the page's
  address or your own database, so the user can come back to it.

## List past conversations

`useConversationList` loads the first page of the user's conversations when the component
mounts, most recent first. The host decides which ones the user may see
([`access-control.md`](./access-control.md#the-history-list)).

```tsx
import { useEffect } from 'react'
import { useConversationList } from '@rharvey/whorl-react'

interface HistoryProps {
  token: string
  /** The open chat's `activeRun?.runId`, which changes with each message sent. */
  latestRun: string | undefined
  onSelect: (conversationId: string) => void
}

export function History({ token, latestRun, onSelect }: HistoryProps) {
  const { conversations, loading, hasMore, error, loadMore, refresh } = useConversationList({
    baseUrl: '/whorl',
    headers: { authorization: `Bearer ${token}` },
  })

  useEffect(() => {
    if (latestRun !== undefined) void refresh()
  }, [latestRun, refresh])

  return (
    <nav aria-label="Past conversations">
      {conversations.map((row) => (
        <button key={row.conversationId} onClick={() => onSelect(row.conversationId)}>
          {row.preview ?? 'Untitled'} · {new Date(row.lastActivity).toLocaleDateString()}
        </button>
      ))}
      {error !== undefined && <p role="alert">The list did not load.</p>}
      {hasMore && (
        <button disabled={loading} onClick={() => void loadMore()}>
          Show more
        </button>
      )}
    </nav>
  )
}
```

- **The list does not update by itself**, because the host has no stream for it. Call
  `refresh` when something may have changed. The example does so after each message, so a
  new conversation appears as soon as its first message is saved.
- **`refresh` reloads as many rows as the list shows**, so a user who pressed "Show more"
  keeps their place. The old rows stay on screen until the new ones arrive.
- **`loadMore` and `refresh` never reject.** A failure goes in `error`, and the rows
  already loaded stay. The next call clears it.
- **`agent`, `archived` and `limit` narrow the list.** Archived conversations are left out
  unless you ask for them, and `limit` sets the rows per page.

## Answer a tool that waits for the user

Two kinds of tool call stop the run until the user acts. A
[client-side tool](./client-side-tools.md) needs a result from the page, and a tool with
[`needsApproval`](./approving-tool-calls.md) needs a yes or a no. `pausedToolCall` holds
the call that waits, and its `waitingFor` says which kind it is.

```tsx
import type { Conversation } from '@rharvey/whorl-react'

export function WaitingCall({ chat }: { chat: Conversation }) {
  const call = chat.pausedToolCall
  if (call === undefined) return null

  if (call.waitingFor === 'approval') {
    const decide = (approved: boolean) => void chat.decideToolCall(call.toolCallId, { approved })
    return (
      <div role="group" aria-label="Approval">
        <p>Let the assistant run {call.name}?</p>
        {call.arguments?.kind === 'inline' && <pre>{call.arguments.data}</pre>}
        <button onClick={() => decide(true)}>Allow</button>
        <button onClick={() => decide(false)}>Decline</button>
      </div>
    )
  }

  return (
    <label>
      Pick a date
      <input
        type="date"
        onChange={(event) =>
          void chat.answerToolCall(call.toolCallId, { content: event.target.value })
        }
      />
    </label>
  )
}
```

Render one component per client-side tool, chosen by `call.name`. The call's `arguments`
hold what the model asked for as JSON text in `data`, so parse it to show a question or
fill in a form. The model wrote that text, so render it as text and never as HTML. A tool
that sets `showArguments: false` sends `kind: 'redacted'` with no `data`
([Choose what the person sees](./approving-tool-calls.md#choose-what-the-person-sees)).

A tool that needs no click, such as a location lookup, can answer from an effect. Read the
`toolCallId` into a variable and list that in the effect's dependencies. The call itself
is a new object after every update, so listing it would answer again.

## What to expect

- **Call `useConversation` once per conversation on a page.** Each call opens its own connection.
  Pass the result to child components, or put it in a context of your own.
- **Inline `headers` are fine.** Every request reads the latest ones, so a refreshed token
  takes effect without a reconnect. `headers` can also be a function that fetches a token.
- **Give the components a new `key` when another user signs in**, such as
  `<Chat key={userId} />`. New headers alone do not clear the messages already on the
  page, so the next user would see the last user's conversation.
- **A new `conversationId` starts clean.** The old connection closes, and the messages are
  empty until the new conversation arrives.
- **`accessDenied` says the host keeps this user out.** The hook sets it, and
  `connectionStatus` is `closed`. Show a message in place of the chat when it is set,
  because messages that arrived before the host took access away are still in `messages`.
  [`access-control.md`](./access-control.md) covers how the host decides.
- **A server render shows no messages.** With Next.js and similar frameworks, the hook
  returns `connecting` and an empty list on the server, and connects in the browser. Put
  `'use client'` at the top of the file that calls it.
- **The functions keep their identity** while the conversation stays the same. You can
  list `sendMessage` in an effect's dependencies.
- **A long conversation renders often while text streams**, because each piece of text is
  an update. Wrap your message component in `memo`. A message object never changes once
  it is in `messages`, so only the streaming text renders again.
- **Strict mode connects twice in development.** React mounts each component a second time
  to find missing cleanup. The first connection closes, and production connects once.

[Record 0070](./decisions/0070-the-react-hook-connects-on-subscribe.md) gives the reasons
behind these choices.
