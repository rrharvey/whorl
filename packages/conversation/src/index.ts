/**
 * The conversation tree: an append-only tree of messages, and the commands that
 * move its head.
 *
 * The tree is a fold over the conversation-scoped log stream. It is a reader of
 * the log, never a store that also emits events — see `fold.ts`. Everything an
 * edit, a regeneration, a retry, or a fork does is the same write: a node under
 * an older parent, and a head that now points at it.
 */

export type { BranchReason, MessageNode, MessageRole, ProviderReasoning, ToolCall } from './node.js'

export {
  BRANCH_CREATED,
  MESSAGE_APPENDED,
  PATH_MOVED,
  TREE_EVENT_VERSIONS,
  type BranchCreated,
  type BranchCreatedPayload,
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
  CommandContext,
  CreateBranchCommand,
  MessageDraft,
  MovePathCommand,
} from './commands.js'

export { ConversationWriter, openConversation, type ConversationWriterOptions } from './writer.js'
