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
  DEFAULT_REVEAL_TAGS,
  projectContent,
  type ClientContent,
  type RedactedContent,
  type VisibleInlineContent,
  type VisibleRefContent,
} from './content.js'

export {
  projectMessageNode,
  type ClientMessageNode,
  type ClientProviderReasoning,
  type ClientToolCall,
} from './message.js'

export {
  CLIENT_PROTOCOL_HEADER,
  CLIENT_PROTOCOL_VERSION,
  parseProtocolVersion,
  UNSUPPORTED_PROTOCOL,
  type CaughtUpData,
  type UnsupportedProtocolBody,
} from './protocol.js'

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
