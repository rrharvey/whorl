/**
 * A framework-agnostic client for `@rrharvey/whorl/http`'s HTTP API.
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
} from './client.js'

export {
  applyClientEvent as applyClientEventToTree,
  currentPath,
  EMPTY_TREE,
  pathTo,
  type BranchPoint,
  type ConversationTree,
} from './fold.js'

export {
  type DeltaProgress,
  type ReconciledState,
  type ToolCallProgress,
  type ToolCallStatus,
} from './reconcile.js'

export { type RequestHeaders } from './transport.js'

export {
  ConversationDeletedError,
  NoSuchRunError,
  OtherAgentError,
  RunNotRunningError,
  StaleHeadConflict,
  UnsupportedProtocolError,
  WhorlHttpError,
} from './types.js'
