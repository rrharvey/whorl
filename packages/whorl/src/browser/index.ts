/**
 * A framework-agnostic client for `@rharvey/whorl/http`'s HTTP API.
 *
 * `createConversationClient` is the facade: a subscribe-based object that
 * turns the raw REST + SSE wire protocol into an already-folded message
 * list, reconciled tool-call/streaming-text progress, and a few plain
 * methods. No UI framework assumptions — a React/Vue/Svelte adapter is a
 * thin layer on top of this, not part of this package.
 *
 * @packageDocumentation
 */

export {
  createConversationClient,
  type ActiveRun,
  type CancelResult,
  type ClientState,
  type ConversationClient,
  type ConversationClientOptions,
  type SendMessageOptions,
} from './client.js'

export { currentPath, pathTo, type BranchPoint, type ConversationTree } from './fold.js'

export { type ToolCallProgress, type ToolCallStatus } from './reconcile.js'

export {
  listConversations,
  type FileUpload,
  type ListConversationsOptions,
  type RequestHeaders,
} from './transport.js'

export { parseSkillCall, type SkillCall } from '../client/skill-call.js'

export type {
  ConversationListItem,
  ConversationListPage,
  MessageFile,
  SkillListItem,
  UploadedFile,
} from '../client/index.js'

export {
  AccessDeniedError,
  ConversationDeletedError,
  NoSuchRunError,
  OtherAgentError,
  RunNotRunningError,
  StaleHeadConflict,
  UnsupportedProtocolError,
  WhorlHttpError,
} from './types.js'
