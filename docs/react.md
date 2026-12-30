# Building a chat page in React

<!-- covers: packages/react/src/** packages/whorl/src/browser/client.ts -->

Two React hooks turn your [server](./hosting.md) into a chat page. `useConversation` gives a
component the messages, the answer as it is being written, and functions to send, stop and answer.
`useConversationList` gives it the user's past conversations, for the list beside the chat.

The hooks draw nothing. You write the page, and the examples here are a starting point to copy.

You need a running server first. [`examples/web-host`](../examples/web-host) is one you can copy. It
answers from a script and needs no API key, so you can build the page before you have a model. With
Next.js, put `'use client'` at the top of any file that uses the hooks.

## Where the messages live

You keep no copy of the messages yourself. Everything comes from the server, so reloading the page
or opening a second tab shows the same conversation, and a lost connection picks up where it was.
The component updates by itself whenever something changes.

## A chat page

```sh
pnpm add @rharvey/whorl @rharvey/whorl-react
```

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

- **Wait for `live`.** Before that, the hook may not know the newest message, and the server refuses
  one that doesn't follow it.
- **`sendMessage` finishes when the message is saved,** not when the answer is done. The answer
  arrives in `streamingText`, then in `messages`.
- **`cancelActiveRun` stops the answer.** It returns `ok: false` if it couldn't.
- **`listSkills` names the skills your user may call,** and `sendMessage(text, { skill: name })`
  calls one with `text` as its arguments ([Skills](./skills.md#slash-commands-in-your-page)).
- **To start a conversation, make up an id,** such as `crypto.randomUUID()`, and send a message.
  Keep the id in the page's address so the user can come back.

## List past conversations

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

The list doesn't update on its own. Call `refresh` when something may have changed, as this example
does after each message. `loadMore` and `refresh` never throw. An error goes in `error`, and the
rows stay. You can pass `agent`, `archived` and `limit` to narrow the list. The server decides
[which conversations a user may see](./access-control.md#the-history-list).

## Answer a tool that waits for the user

Two kinds of tool stop and wait: one that [runs in the browser](./client-side-tools.md) and needs a
result, and one that needs [approval](./approving-tool-calls.md). `pausedToolCall` is the one that
is waiting.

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

Choose what to show by `call.name`. `call.arguments.data` holds what the model asked for, as JSON
text. The model wrote it, so never show it as HTML.

If a tool can answer without the user, such as finding a location, do it in an effect that depends
on `toolCallId`. The `call` object changes on every update, so an effect that depends on it would
answer again.

## Show what your agent is doing

Some work takes a while, and until it ends the user sees nothing new. Your code can say what it is
doing with `progress`. A tool finds it in the second argument to `run`:

<!-- docs-check setup
declare function search(query: string): Promise<readonly string[]>
declare function summarize(notes: readonly string[]): Promise<string>
-->

```ts
import { tool } from '@rharvey/whorl'

const searchNotes = tool({
  name: 'search_notes',
  description: 'Searches the notes and sums up what it finds.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  run: async ({ query }, { progress }) => {
    progress({ label: 'Searching your notes' })
    const found = await search(String(query))
    progress({ label: `Reading ${found.length} notes` })
    return await summarize(found)
  },
})
```

Other code that runs during a turn gets the same function:

- A [hook](./customizing-the-prompt.md#hooks) finds it on its context: `run: async ({ progress })`.
- A [reply check](./checking-a-reply.md) finds it on its input: `check: async ({ text, progress })`.
- A [resolver](./customizing-the-prompt.md#resolvers) gets it in its third argument:
  `resolve: async (ref, versionId, { progress })`.

The page finds a tool's latest one on its call, in `pendingToolCalls`. The latest from anything else
is on `activeRun`, because it belongs to no call:

```tsx
import type { Conversation } from '@rharvey/whorl-react'

export function Progress({ chat }: { chat: Conversation }) {
  return (
    <>
      <p>{labelOf(chat.activeRun?.progress)}</p>
      {chat.pendingToolCalls.map((call) => (
        <p key={call.toolCallId}>{labelOf(call.progress) ?? 'Working…'}</p>
      ))}
    </>
  )
}

function labelOf(progress: unknown): string | undefined {
  if (typeof progress !== 'object' || progress === null || !('label' in progress)) return undefined
  return typeof progress.label === 'string' ? progress.label : undefined
}
```

- **It goes away by itself.** A tool's goes with its call. `activeRun.progress` goes when the model's
  next message starts to arrive or the turn stops, so a hook doesn't have to clear it.
- **Everyone who can open the conversation can see it.** Whorl sends progress exactly as your code
  wrote it, so leave out anything private.
- **It can go missing.** Whorl doesn't save progress. A page that loads during a turn waits for the
  next one, so always have something to show without it.
- **It can't carry a result.** The model never sees progress. More than 4,096 bytes of JSON throws
  an error where you call it.

[Record 0082](./decisions/0082-progress-is-a-hint-nothing-depends-on.md) has the reasons.

## What to expect

- **Call `useConversation` once for each conversation on the page.** Each call opens a connection.
  Pass the result down to other components.
- **Change `key` when the user changes,** as in `<Chat key={userId} />`. New `headers` alone don't
  clear the old messages.
- **`headers` can be a function** that fetches a fresh token.
- **When `accessDenied` is set, hide the chat.** Messages that arrived before the user lost access
  are still in `messages`.
- **Nothing shows in a server render.** The hook connects once it is in the browser.
- **Long conversations update often while text streams.** Wrap your message component in `memo`. A
  finished message never changes.
- **In development, React's strict mode connects twice.** Production connects once.

[Putting your agent on a server](./hosting.md#the-browser-side) covers the client these hooks use.
The reasons are in [record 0070](./decisions/0070-the-react-hook-connects-on-subscribe.md).
