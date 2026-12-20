/**
 * The identifiers events and commands carry.
 *
 * They are all strings underneath, and the envelope holds six of them side by
 * side. Branding makes a swapped pair a compile error. Without it the swap gets
 * written down and kept: events are never edited, so a mix-up that ships is a
 * mix-up forever.
 */

declare const brand: unique symbol

type Branded<TBrand extends string> = string & { readonly [brand]: TBrand }

/** Unique per event. Minted by {@link newEventId} as a ULID. */
export type EventId = Branded<'EventId'>

/** The conversation an event belongs to. Required on every event, in both scopes. */
export type ConversationId = Branded<'ConversationId'>

/** A single agent run. Absent on conversation-scoped events. */
export type RunId = Branded<'RunId'>

/** Spans a whole request, across runs and sub-runs. */
export type TraceId = Branded<'TraceId'>

/** One assembly, one model exchange, and the tool activity that response demanded. */
export type StepId = Branded<'StepId'>

/** One tool call, from request through outcome. */
export type ToolCallId = Branded<'ToolCallId'>

/**
 * One node in the append-only conversation tree.
 *
 * The only identifier here that no event carries. It rides inbound commands as
 * `expectedHeadNodeId`, naming the head the client believed it was writing to.
 * Every command that moves the head or appends at it carries one, so the
 * conversation writer can compare it to the real head before applying the
 * command: a match goes through, a mismatch is rejected and the real head is
 * sent back. That is how two clients racing to change the same conversation
 * avoid silently overwriting each other.
 */
export type NodeId = Branded<'NodeId'>

/** The partition key. Opaque to the framework; the host defines tenancy. */
export type TenantId = Branded<'TenantId'>

/**
 * Which actor — a specific user, service account, or API key.
 *
 * Always a stand-in id the host issued, like `usr_8f3k2`, never a raw identity. The
 * map from stand-in id to person lives outside the event system. So erasing
 * someone starts with deleting a row in that map, not editing permanent records.
 *
 * It does not finish there. Payload content in retained events can identify a
 * person on its own, so the mapping delete covers the envelope and nothing more.
 */
export type PrincipalId = Branded<'PrincipalId'>

/**
 * The one place a plain string becomes a branded one. Every constructor below
 * calls it, so the package holds exactly one brand cast and it sits right after
 * the check that earns it.
 *
 * Both lint rules turned off here are good rules that do not fit this case. A
 * type parameter used only in the return type, and a cast that narrows, are
 * what branding *is*. Penning them into this one function is how they stay on
 * everywhere else.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
function checkedId<T extends string>(field: string, value: unknown): T {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`)
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as T
}

/** Checks a string and returns it as an event id. */
export function eventId(value: string): EventId {
  return checkedId('eventId', value)
}

/** Checks a string and returns it as a conversation id. */
export function conversationId(value: string): ConversationId {
  return checkedId('conversationId', value)
}

/** Checks a string and returns it as a run id. */
export function runId(value: string): RunId {
  return checkedId('runId', value)
}

/** Checks a string and returns it as a trace id. */
export function traceId(value: string): TraceId {
  return checkedId('traceId', value)
}

/** Checks a string and returns it as a step id. */
export function stepId(value: string): StepId {
  return checkedId('stepId', value)
}

/** Checks a string and returns it as a tool call id. */
export function toolCallId(value: string): ToolCallId {
  return checkedId('toolCallId', value)
}

/** Checks a string and returns it as a message node id. */
export function nodeId(value: string): NodeId {
  return checkedId('nodeId', value)
}

/** Checks a string and returns it as a tenant id. */
export function tenantId(value: string): TenantId {
  return checkedId('tenantId', value)
}

/**
 * Rejects anything with an `@` in it. That catches the most common way a raw
 * identity reaches a permanent record: an email address. The check is crude on
 * purpose. Stand-in ids never contain `@`, so it costs nothing and needs no upkeep.
 *
 * It catches that one mistake, not the rule. A bare username has no `@` and
 * passes this check too, but it still isn't a valid stand-in id — a stand-in id
 * has to be host-issued, like `usr_8f3k2`, not a human-recognizable name.
 * Passing this check is not evidence that a value is a stand-in id.
 */
export function principalId(value: string): PrincipalId {
  if (value.includes('@')) {
    throw new TypeError(
      'principalId must be a stand-in id the host issued, not a raw identity — got a value containing "@"',
    )
  }
  return checkedId('principalId', value)
}
