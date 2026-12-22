/**
 * A React hook over the browser client in `@rharvey/whorl/browser`.
 *
 * `useConversation` opens one conversation on a Whorl HTTP host and keeps the
 * component current with it: the messages, the text as it streams, and the
 * tool call that waits for the user. The same value carries the functions
 * that send a message and answer that call.
 *
 * @packageDocumentation
 */

export { useConversation, type Conversation, type PausedToolCall } from './use-conversation.js'
