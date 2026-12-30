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
  nodeId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
} from './ids.js'

export { ulid } from './ulid.js'

export type {
  ContentHash,
  ContentPart,
  DroppedContent,
  InlineContent,
  RefContent,
} from './content.js'

export type {
  ConversationScopedEvent,
  Durability,
  DurableEvent,
  Initiator,
  RunScopedEvent,
  TransientEvent,
  WhorlEvent,
} from './envelope.js'

export type { JsonValue } from './json.js'

export { type ParseFailure, type ParseResult, type ParseSuccess } from './parse.js'

export { EVENT_TYPES } from './event-types.js'
