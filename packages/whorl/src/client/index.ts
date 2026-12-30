/**
 * The client-stream projection.
 *
 * Turns a raw durable or transient event into what the least trusted
 * consumer — a client the framework did not author — may see, or drops it
 * entirely. No transport, no persistence, no checkpoint: this package decides
 * what a client may see, not how an event reaches one. See `project.ts` for
 * the reasoning.
 *
 * @packageDocumentation
 */

export {
  type ClientContent,
  type RedactedContent,
  type VisibleInlineContent,
  type VisibleRefContent,
} from './content.js'

export {
  type ClientMessageNode,
  type ClientProviderReasoning,
  type ClientToolCall,
} from './message.js'

export {
  CLIENT_PROTOCOL_HEADER,
  CLIENT_PROTOCOL_VERSION,
  type ConversationListItem,
  type ConversationListPage,
  type MessageFile,
  type SkillListItem,
  type UploadedFile,
} from './protocol.js'

export { parseSkillCall, type SkillCall } from './skill-call.js'

export {
  toClientEvent,
  type ClientEvent,
  type ClientModelResponseCompletedPayload,
  type ClientModelResponseFailedPayload,
  type ClientProjectionOptions,
  type ClientRunCancelledPayload,
  type ClientRunStartedPayload,
  type ClientToolCallCompletedPayload,
  type ClientToolCallFailedPayload,
  type ClientToolCallRequestedPayload,
  type ClientToolCallStartedPayload,
} from './project.js'
