/**
 * The three conversation-scoped events that build the tree, the one that names
 * the agent a conversation belongs to, the two that archive and unarchive it,
 * and the one that ends it.
 *
 * All of them are conversation-scoped: they are facts about the conversation
 * itself, not about any one run, and they outlive whatever run happened to be
 * in flight when they occurred. The envelope says so by leaving `runId` out.
 *
 * No event carries `expectedHeadNodeId`. That field's job is to check a
 * command against the current head before anything is written. A rejected
 * command writes nothing, and on an accepted one the field would only repeat
 * the head the log already shows.
 */

import type { ConversationScopedEvent, NodeId } from '../events/index.js'
import type { BranchReason, MessageNode } from './node.js'

/**
 * The `message.appended` event type.
 *
 * @stable
 */
export const MESSAGE_APPENDED = 'message.appended'
/**
 * The `branch.created` event type.
 *
 * @stable
 */
export const BRANCH_CREATED = 'branch.created'
/**
 * The `path.moved` event type.
 *
 * @stable
 */
export const PATH_MOVED = 'path.moved'

/**
 * A message joined the tree, and the head now points at it.
 *
 * The append moves the head. A normal send is one event, not a
 * `message.appended` chased by a `path.moved` that says the obvious.
 *
 * @stable
 */
export type MessageAppended = ConversationScopedEvent<typeof MESSAGE_APPENDED, MessageNode>

/**
 * A fork was cut at `fromNodeId`. It moves nothing on its own — the
 * `message.appended` that follows it does.
 *
 * @stable
 */
export interface BranchCreatedPayload {
  readonly fromNodeId: NodeId
  readonly reason: BranchReason
}

/**
 * The `branch.created` event.
 *
 * @stable
 */
export type BranchCreated = ConversationScopedEvent<typeof BRANCH_CREATED, BranchCreatedPayload>

/**
 * The head moved and nothing was appended: a rewind, or a switch between two
 * branches that both already have messages.
 *
 * `fromNodeId` is derivable by folding, but the rule is one record and no
 * joins. Audit reads "moved from X to Y" off this record alone. It is absent
 * when the conversation had no head yet.
 *
 * @stable
 */
export interface PathMovedPayload {
  readonly fromNodeId?: NodeId
  readonly toNodeId: NodeId
}

/**
 * The `path.moved` event.
 *
 * @stable
 */
export type PathMoved = ConversationScopedEvent<typeof PATH_MOVED, PathMovedPayload>

/**
 * The `conversation.deletion.marked` event type.
 *
 * @stable
 */
export const CONVERSATION_DELETION_MARKED = 'conversation.deletion.marked'

/**
 * Why a conversation was deleted: a person asked, a retention clock ran out, or
 * an operator acted.
 *
 * Afterwards this is the only thing that tells the three apart, which is why a
 * fixed set of values is written down before the first event rather than left
 * to whatever each caller passes. Who asked is on the envelope, as `principal`.
 *
 * The set may grow. A reader that meets a value it does not know still treats
 * the conversation as deleted, because the reason is not what makes it true.
 *
 * @stable
 */
export type DeletionReason = 'user-request' | 'retention' | 'admin'

/**
 * A conversation was deleted. This is the first of deletion's two phases.
 *
 * From here the conversation is closed: no message, no branch, no move, no run.
 * The bytes go later, once every reader a host registered has folded past this
 * point — and that second phase writes no event, because it destroys the stream
 * this one is on.
 *
 * There is no range. It is the whole conversation, which is also the unit blobs
 * are scoped to. Destroying part of a live conversation is redaction, a
 * different thing that will get its own type.
 *
 * @stable
 */
export interface ConversationDeletionMarkedPayload {
  readonly reason: DeletionReason
}

/**
 * The `conversation.deletion.marked` event.
 *
 * @internal
 */
export type ConversationDeletionMarked = ConversationScopedEvent<
  typeof CONVERSATION_DELETION_MARKED,
  ConversationDeletionMarkedPayload
>

/**
 * Its own constant rather than a row in {@link TREE_EVENT_VERSIONS}, because
 * that table is keyed by `TreeEventType` and this is not a tree event — it
 * builds no node and moves no head.
 *
 * @stable
 */
export const CONVERSATION_DELETION_MARKED_VERSION = 1

/**
 * The `conversation.agent.bound` event type.
 *
 * @stable
 */
export const CONVERSATION_AGENT_BOUND = 'conversation.agent.bound'

/**
 * The conversation belongs to one named agent.
 *
 * A host that runs several agents over one database has to know which agent a
 * conversation was started with, so a later message never runs one agent's
 * turn over another agent's messages. The binding is written once, as the
 * first event on the conversation stream, in the same batch as the first
 * message. So seq 1 answers which agent a conversation belongs to, and a reader
 * listing conversations by agent reads one record per conversation.
 *
 * A conversation whose seq 1 is anything else has no binding. Every
 * conversation written before this event existed is one of those, and so is a
 * conversation started without naming an agent. The host decides what such a
 * conversation counts as. `createHttpHost` serves it as its default agent.
 *
 * @stable
 */
export interface ConversationAgentBoundPayload {
  /** The agent's name, as the host named it. */
  readonly agent: string
}

/**
 * The `conversation.agent.bound` event.
 *
 * @internal
 */
export type ConversationAgentBound = ConversationScopedEvent<
  typeof CONVERSATION_AGENT_BOUND,
  ConversationAgentBoundPayload
>

/**
 * Its own constant for the reason {@link CONVERSATION_DELETION_MARKED_VERSION}
 * gives: the binding builds no node and moves no head.
 *
 * @stable
 */
export const CONVERSATION_AGENT_BOUND_VERSION = 1

/**
 * The `conversation.archived` event type.
 *
 * @stable
 */
export const CONVERSATION_ARCHIVED = 'conversation.archived'
/**
 * The `conversation.unarchived` event type.
 *
 * @stable
 */
export const CONVERSATION_UNARCHIVED = 'conversation.unarchived'

/**
 * The payload of `conversation.archived` and `conversation.unarchived`: empty.
 * Who did it is on the envelope as `principal`, and when is its `ts`.
 *
 * @stable
 */
export type ConversationArchivePayload = Readonly<Record<never, never>>

/**
 * The conversation was archived: a person asked for it to be kept out of
 * listings. Nothing else changes. It still takes messages and runs, and its
 * messages still reach the model.
 *
 * @internal
 */
export type ConversationArchived = ConversationScopedEvent<
  typeof CONVERSATION_ARCHIVED,
  ConversationArchivePayload
>

/**
 * The conversation was unarchived, and is listed again.
 *
 * @internal
 */
export type ConversationUnarchived = ConversationScopedEvent<
  typeof CONVERSATION_UNARCHIVED,
  ConversationArchivePayload
>

/**
 * The `v` both archive events write. Its own constant for the reason
 * {@link CONVERSATION_DELETION_MARKED_VERSION} gives: neither builds a node or
 * moves the head.
 *
 * @stable
 */
export const CONVERSATION_ARCHIVE_VERSION = 1

/**
 * Any event that changes the conversation tree or the conversation itself.
 *
 * @stable
 */
export type TreeEvent = MessageAppended | BranchCreated | PathMoved

/**
 * The type name of any {@link TreeEvent}.
 *
 * @stable
 */
export type TreeEventType = TreeEvent['type']

/**
 * The `v` each type writes: its payload's schema version, not the envelope's and
 * not the stream's. Each one bumps on its own, which is why this is a table
 * rather than a single number.
 *
 * @stable
 */
export const TREE_EVENT_VERSIONS: Record<TreeEventType, number> = {
  [MESSAGE_APPENDED]: 1,
  [BRANCH_CREATED]: 1,
  [PATH_MOVED]: 1,
}
