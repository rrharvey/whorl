# @rrharvey/whorl-events API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-events.md) has the full comments.

- interface `Actor`: Kind plus principal — used for the actor that resolved a suspended call.
- const `CONTENT_TAGS: readonly ["user-content", "model-output", "internal", "tool-io", "secret"]`: Content tags — what a piece of content *is*, never who may see it.
- type `ContentHash`: `<algorithm>:<digest>` — `sha256:9f86d081…`.
- type `ContentPart`: One piece of content on an event: inline bytes, a reference to a stored blob, or a dropped secret.
- type `ContentTag`: The launch vocabulary.
- function `conversationId(value: string): ConversationId`: Checks a string and returns it as a conversation id.
- type `ConversationId`: The conversation an event belongs to.
- type `ConversationScopedEvent`: A durable event belonging to a conversation, with no run in flight.
- function `decodeEvent(bytes: Uint8Array): ParseResult<WhorlEvent>`: Reads bytes back into an event, or reports why it could not.
- interface `DroppedContent`: Content thrown away before the event was written.
- type `Durability`: `durable` events go through the durable log.
- type `DurableEvent`: An event the log keeps, on a run's stream or a conversation's.
- function `encodeEvent(event: WhorlEvent): Uint8Array`: Turns an event into the bytes the log stores.
- const `ENVELOPE_VERSION: 1`: The envelope version this build writes and can read.
- const `EVENT_TYPES`: Every event type, grouped by the thing it describes.
- type `EventDurability`: Whether the log keeps the event.
- function `eventId(value: string): EventId`: Checks a string and returns it as an event id.
- type `EventId`: Unique per event.
- type `EventStream`: Which stream an event goes on: its run's, its conversation's, or either.
- type `EventType`: The name of any event type in EVENT_TYPES.
- interface `EventTypeInfo`: One event type and what it records.
- type `Initiator`: The *kind* of actor.
- interface `InlineContent`: Small text carried in the event.
- function `isContentTag(value: string): value is "user-content" | "model-output" | "internal" | "tool-io" | "secret"`: Whether a string is one of Whorl's content tags.
- function `isEventType(type: string): type is "run.started" | "run.completed" | "run.failed" | "run.cancelled" | "run.paused" | "run.status.changed" | "step.started" | "step.completed" | "step.failed" | "context.assembled" | "context.compacted" | "context.state.appended" | "context.state.denied" | "model.request.started" | "model.request.retried" | "model.request.abandoned" | "model.response.completed" | "model.response.failed" | "model.output.delta" | "model.reasoning.delta" | "message.appended" | "branch.created" | "path.moved" | "conversation.agent.bound" | "conversation.archived" | "conversation.unarchived" | "conversation.deletion.marked" | "tool.call.requested" | "tool.call.authorized" | "tool.call.denied" | "tool.call.started" | "tool.call.completed" | "tool.call.failed" | "tool.call.expired" | "tool.arguments.delta" | "guardrail.evaluated"`: Whether this build knows the type.
- function `isUlid(value: string): boolean`: Whether a string is a well-formed ULID: 26 characters of Crockford base 32.
- function `newEventId(atMs?: number): EventId`: Mints an event ID.
- function `newNodeId(atMs?: number): NodeId`: Mints a conversation tree node ID.
- function `nodeId(value: string): NodeId`: Checks a string and returns it as a message node id.
- type `NodeId`: One node in the append-only conversation tree.
- function `parseEnvelope(value: unknown): ParseResult<WhorlEvent>`: Checks the envelope.
- interface `ParseFailure`: A value that failed to parse, with every problem found.
- type `ParseResult`: The result of parsing a value: the value, or the problems found.
- interface `ParseSuccess`: A value that parsed.
- function `principalId(value: string): PrincipalId`: Rejects anything with an `@` in it.
- type `PrincipalId`: Which actor — a specific user, service account, or API key.
- interface `RefContent`: Content stored as a blob, named by its uri.
- function `runId(value: string): RunId`: Checks a string and returns it as a run id.
- type `RunId`: A single agent run.
- type `RunScopedEvent`: A durable event belonging to a run.
- function `stepId(value: string): StepId`: Checks a string and returns it as a step id.
- type `StepId`: One assembly, one model exchange, and the tool activity that response demanded.
- function `tenantId(value: string): TenantId`: Checks a string and returns it as a tenant id.
- type `TenantId`: The partition key.
- function `toolCallId(value: string): ToolCallId`: Checks a string and returns it as a tool call id.
- type `ToolCallId`: One tool call, from request through outcome.
- function `traceId(value: string): TraceId`: Checks a string and returns it as a trace id.
- type `TraceId`: Spans a whole request, across runs and sub-runs.
- type `TransientEvent`: A token delta or a partial tool argument.
- function `ulid(atMs: number): string`: Makes a ULID.
- const `ULID_LENGTH: number`: Every ULID is exactly this long.
- function `ulidTimestamp(value: string): number`: Reads back the timestamp a ULID was minted with.
- type `WhorlEvent`: Any event, durable or transient.
