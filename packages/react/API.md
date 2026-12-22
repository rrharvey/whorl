# @rharvey/whorl-react API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rharvey/whorl-react.md) has the full comments.

Entries whose names end in `/advanced` hold the advanced exports, which may change in any
minor release. Every other entry holds stable exports, which keep their shape until the next
major release.

- interface `Conversation`: What useConversation returns: the conversation's current state, and the functions that act on it.
- interface `ConversationList`: What useConversationList returns: the rows loaded so far, and the functions that load more.
- type `ConversationListOptions`: Settings for useConversationList: where the host is, and which conversations to list.
- interface `PausedToolCall`: The tool call a paused run waits on, ready to show to the user.
- function `useConversation(options: ConversationClientOptions): Conversation`: Opens a conversation and keeps the component current with it.
- function `useConversationList(options: ConversationListOptions): ConversationList`: Lists the signed-in user's conversations, for a history list beside a chat.
