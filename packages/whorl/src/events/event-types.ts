/**
 * Every event type Whorl writes, in one list.
 *
 * The packages that write events keep their own constants, such as
 * `RUN_STARTED` in `@rharvey/whorl/run`. A test in that package checks that
 * its constants and this list name the same types, so a new type cannot ship
 * without an entry here. The dev tools read the list to tell a known type from
 * one a newer build wrote, and the docs build their table of event types from
 * it.
 *
 * This file imports nothing, so a script can load it straight from source.
 */

/**
 * Which stream an event goes on: its run's, its conversation's, or either.
 *
 * @advanced
 */
export type EventStream = 'run' | 'conversation' | 'either'

/**
 * Whether the log keeps the event. A transient event goes only to the clients
 * watching live. It either repeats what a later durable event carries, or is a
 * hint nothing depends on.
 *
 * @internal
 */
export type EventDurability = 'durable' | 'transient'

/**
 * One event type and what it records.
 *
 * @internal
 */
export interface EventTypeInfo {
  /** The type name, such as `run.started`. */
  readonly type: string
  /** The thing the event describes, used to group the list. */
  readonly entity: string
  readonly stream: EventStream
  readonly durability: EventDurability
  /** What the event records, in a phrase. */
  readonly summary: string
  /**
   * True for a type Whorl defines for readers but never writes itself. A reader
   * should still handle it, because a host may write one.
   */
  readonly notWritten?: true
}

/**
 * Every event type, grouped by the thing it describes.
 *
 * @stable
 */
export const EVENT_TYPES = [
  {
    type: 'run.started',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: 'A run began, with its kind, its agent, and its parent run if it has one',
  },
  {
    type: 'run.completed',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: 'A run finished with an answer',
  },
  {
    type: 'run.failed',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: 'A run ended without an answer, with the reason',
  },
  {
    type: 'run.cancelled',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: 'A run was cancelled. A cancelled turn is written as `run.failed`',
    notWritten: true,
  },
  {
    type: 'run.paused',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: "A run stopped to wait for a client-side tool's result or a person's approval",
  },
  {
    type: 'run.recovered',
    entity: 'Run',
    stream: 'run',
    durability: 'durable',
    summary: 'A later process found the run left open by a crash, and ended it or carried it on',
  },
  {
    type: 'run.status.changed',
    entity: 'Run',
    stream: 'conversation',
    durability: 'durable',
    summary: 'A marker on the conversation that one of its runs changed state',
  },
  {
    type: 'run.progress',
    entity: 'Run',
    stream: 'run',
    durability: 'transient',
    summary: 'What a tool, hook, reply check or resolver says it is doing',
  },
  {
    type: 'step.started',
    entity: 'Step',
    stream: 'run',
    durability: 'durable',
    summary: 'One model call and its tool calls began',
  },
  {
    type: 'step.completed',
    entity: 'Step',
    stream: 'run',
    durability: 'durable',
    summary: 'A step finished',
  },
  {
    type: 'step.failed',
    entity: 'Step',
    stream: 'run',
    durability: 'durable',
    summary: 'A step ended without finishing, with the reason',
  },
  {
    type: 'context.assembled',
    entity: 'Context',
    stream: 'run',
    durability: 'durable',
    summary: 'The prompt a step sent, recorded so it can be rebuilt and checked',
  },
  {
    type: 'context.compacted',
    entity: 'Context',
    stream: 'run',
    durability: 'durable',
    summary: 'Old turns were replaced by a summary to fit the context budget',
  },
  {
    type: 'context.state.appended',
    entity: 'Context state',
    stream: 'either',
    durability: 'durable',
    summary: 'A hook, tool, or the host changed a slot',
  },
  {
    type: 'context.state.denied',
    entity: 'Context state',
    stream: 'either',
    durability: 'durable',
    summary: "A slot change was refused by the slot's rules",
  },
  {
    type: 'model.request.started',
    entity: 'Model',
    stream: 'run',
    durability: 'durable',
    summary: 'A request to the model is about to go out',
  },
  {
    type: 'model.request.retried',
    entity: 'Model',
    stream: 'run',
    durability: 'durable',
    summary: 'A request failed with a retriable error and is going out again',
  },
  {
    type: 'model.request.abandoned',
    entity: 'Model',
    stream: 'run',
    durability: 'durable',
    summary: 'A request whose process died was closed by recovery',
  },
  {
    type: 'model.response.completed',
    entity: 'Model',
    stream: 'run',
    durability: 'durable',
    summary: "The model's full answer, with its usage",
  },
  {
    type: 'model.response.failed',
    entity: 'Model',
    stream: 'run',
    durability: 'durable',
    summary: 'A request ended in an error, with any partial usage',
  },
  {
    type: 'model.output.delta',
    entity: 'Model',
    stream: 'run',
    durability: 'transient',
    summary: 'A piece of answer text as it streams in',
  },
  {
    type: 'model.reasoning.delta',
    entity: 'Model',
    stream: 'run',
    durability: 'transient',
    summary: "A piece of the model's reasoning as it streams in",
  },
  {
    type: 'message.appended',
    entity: 'Message',
    stream: 'conversation',
    durability: 'durable',
    summary: 'A user or assistant message joined the conversation tree',
  },
  {
    type: 'branch.created',
    entity: 'Tree',
    stream: 'conversation',
    durability: 'durable',
    summary: 'An edit, regenerate, retry, or fork started a new branch',
  },
  {
    type: 'path.moved',
    entity: 'Tree',
    stream: 'conversation',
    durability: 'durable',
    summary: 'The head moved to another message without adding one',
  },
  {
    type: 'conversation.agent.bound',
    entity: 'Conversation',
    stream: 'conversation',
    durability: 'durable',
    summary: 'The conversation was bound to one named agent',
  },
  {
    type: 'conversation.archived',
    entity: 'Conversation',
    stream: 'conversation',
    durability: 'durable',
    summary: 'The conversation was archived, so listings leave it out',
  },
  {
    type: 'conversation.unarchived',
    entity: 'Conversation',
    stream: 'conversation',
    durability: 'durable',
    summary: 'The conversation was unarchived, so listings show it again',
  },
  {
    type: 'conversation.deletion.marked',
    entity: 'Conversation',
    stream: 'conversation',
    durability: 'durable',
    summary: 'The conversation was marked for deletion',
  },
  {
    type: 'tool.call.requested',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: 'The model asked for a tool call',
  },
  {
    type: 'tool.call.authorized',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: 'A tool call was allowed to run',
  },
  {
    type: 'tool.call.denied',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: 'A tool call was refused before it ran',
  },
  {
    type: 'tool.call.started',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: 'A tool call is about to run, saved first for a tool with outside effects',
  },
  {
    type: 'tool.call.completed',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: "A tool call's result",
  },
  {
    type: 'tool.call.failed',
    entity: 'Tool',
    stream: 'run',
    durability: 'durable',
    summary: 'A tool call threw or timed out',
  },
  {
    type: 'tool.call.expired',
    entity: 'Tool',
    stream: 'conversation',
    durability: 'durable',
    summary: 'A client-side tool call got no result in time',
  },
  {
    type: 'tool.arguments.delta',
    entity: 'Tool',
    stream: 'run',
    durability: 'transient',
    summary: "A piece of a tool call's arguments as they stream in",
  },
  {
    type: 'guardrail.evaluated',
    entity: 'Guardrail',
    stream: 'run',
    durability: 'durable',
    summary: "A reply check's verdict on a step's text",
  },
] as const satisfies readonly EventTypeInfo[]

/**
 * The name of any event type in {@link EVENT_TYPES}.
 *
 * @advanced
 */
export type EventType = (typeof EVENT_TYPES)[number]['type']

const KNOWN: ReadonlySet<string> = new Set(EVENT_TYPES.map((entry) => entry.type))

/**
 * Whether this build knows the type. A log can hold types a newer build
 * wrote, so a reader keeps an event of an unknown type and shows it plainly.
 *
 * @advanced
 */
export function isEventType(type: string): type is EventType {
  return KNOWN.has(type)
}
