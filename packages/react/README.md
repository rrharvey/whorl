# @rharvey/whorl-react

React hooks for [Whorl](https://www.npmjs.com/package/@rharvey/whorl). `useConversation`
connects to a Whorl HTTP host and gives your component the messages, the answer as it
streams in, and the tool call that waits for the user. `useConversationList` loads the
user's past conversations. Both work with React 18 and later.

```sh
pnpm add @rharvey/whorl @rharvey/whorl-react
```

```tsx
import { useConversation } from '@rharvey/whorl-react'

export function Chat({ conversationId }: { conversationId: string }) {
  const chat = useConversation({ baseUrl: '/whorl', conversationId })
  return (
    <section>
      <p>{chat.messages.length} messages</p>
      <p>{chat.streamingText}</p>
      <button
        disabled={chat.connectionStatus !== 'live'}
        onClick={() => void chat.sendMessage('What is the weather in Lisbon?')}
      >
        Ask
      </button>
    </section>
  )
}
```

[The React page](https://github.com/rrharvey/whorl/blob/main/docs/react.md) has a whole chat
component and a history list, and shows how to answer a waiting tool call. The
[API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/@rharvey/whorl-react.md) lists every export.
Released together with the other Whorl packages under one version. MIT License.
