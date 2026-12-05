/**
 * The event model: the envelope, the identifiers it carries, content parts, and
 * content tags.
 *
 * Nothing here emits or stores events. This package holds the parts that have
 * to be settled before the first event is written, because events are never
 * edited afterwards.
 *
 * @packageDocumentation
 */

export type {
  ConversationId,
  EventId,
  NodeId,
  PrincipalId,
  RunId,
  StepId,
  TenantId,
  ToolCallId,
  TraceId,
} from './ids.js'
export {
  conversationId,
  eventId,
  nodeId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
} from './ids.js'

export { isUlid, newEventId, newNodeId, ulid, ULID_LENGTH, ulidTimestamp } from './ulid.js'

export { CONTENT_TAGS, type ContentTag, isContentTag } from './tags.js'

export type {
  ContentHash,
  ContentPart,
  DroppedContent,
  InlineContent,
  RefContent,
} from './content.js'

export { ENVELOPE_VERSION } from './envelope.js'
export type {
  Actor,
  ConversationScopedEvent,
  Durability,
  DurableEvent,
  Initiator,
  RunScopedEvent,
  TransientEvent,
  WhorlEvent,
} from './envelope.js'

export { parseEnvelope, type ParseFailure, type ParseResult, type ParseSuccess } from './parse.js'

export { decodeEvent, encodeEvent } from './codec.js'

export {
  EVENT_TYPES,
  isEventType,
  type EventDurability,
  type EventStream,
  type EventType,
  type EventTypeInfo,
} from './event-types.js'
