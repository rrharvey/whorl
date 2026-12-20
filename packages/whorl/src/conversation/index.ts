/**
 * The conversation tree: an append-only tree of messages, and the commands that
 * move its head.
 *
 * The tree is a fold over the conversation-scoped log stream. It is a reader of
 * the log, never a store that also emits events — see `fold.ts`. Everything an
 * edit, a regeneration, a retry, or a fork does is the same write: a node under
 * an older parent, and a head that now points at it.
 *
 * @packageDocumentation
 */

export type { BranchReason, MessageNode, MessageRole, ProviderReasoning, ToolCall } from './node.js'

export {
  BRANCH_CREATED,
  CONVERSATION_AGENT_BOUND,
  CONVERSATION_AGENT_BOUND_VERSION,
  CONVERSATION_ARCHIVE_VERSION,
  CONVERSATION_ARCHIVED,
  CONVERSATION_DELETION_MARKED,
  CONVERSATION_DELETION_MARKED_VERSION,
  CONVERSATION_UNARCHIVED,
  MESSAGE_APPENDED,
  PATH_MOVED,
  TREE_EVENT_VERSIONS,
  type BranchCreated,
  type BranchCreatedPayload,
  type ConversationAgentBound,
  type ConversationAgentBoundPayload,
  type ConversationArchivePayload,
  type ConversationArchived,
  type ConversationUnarchived,
  type ConversationDeletionMarked,
  type ConversationDeletionMarkedPayload,
  type DeletionReason,
  type MessageAppended,
  type PathMoved,
  type PathMovedPayload,
  type TreeEvent,
  type TreeEventType,
} from './events.js'

export {
  applyEvent,
  applyRecords,
  currentPath,
  EMPTY_TREE,
  foldStream,
  pathTo,
  selectByPath,
  type BranchPoint,
  type ConversationTree,
} from './fold.js'

export { secretHasher, type SecretHasher, type SecretHashKey } from './content.js'

export { dropSecretAtEmit, tagAtEmit, tagNodeAtEmit } from './emit.js'

export type {
  AppendMessageCommand,
  ApplyResult,
  ArchiveResult,
  CommandContext,
  CreateBranchCommand,
  MarkDeletedCommand,
  MarkDeletedResult,
  MessageDraft,
  MovePathCommand,
} from './commands.js'

export {
  ConversationDeletedError,
  ConversationWriter,
  openConversation,
  type ConversationWriterOptions,
} from './writer.js'

export { conversationAgent, listAgentConversations, type AgentConversationQuery } from './agents.js'

export {
  destroyMarkedConversation,
  findMarkedConversations,
  type ConversationEraser,
  type DestroyOutcome,
  type DestroyRequest,
  type ErasedRows,
  type MarkedConversation,
  type MarkedConversationQuery,
} from './destroy.js'
