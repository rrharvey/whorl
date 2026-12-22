/**
 * Who may use one conversation: the question the HTTP host asks the host
 * author, once the identity resolver has said who is calling.
 *
 * The tenant is the wall Whorl keeps by itself. Inside a tenant, Whorl cannot
 * know who shares what with whom, so it asks. This file holds the shape of that
 * question and the one ready-made answer.
 */

/**
 * What a request would do to a conversation.
 *
 * - `read`: see it. The event stream, a run's state, a stored file, and a row
 *   in the conversation list.
 * - `write`: add to it or steer it. A message, an upload, a branch, a move
 *   between branches, a tool's result, a decision on a tool call that waits for
 *   approval, and a cancel.
 * - `delete`: mark it deleted, which cannot be undone.
 *
 * @stable
 */
export type ConversationAction = 'read' | 'write' | 'delete'

/**
 * One access question: may this caller do this to this conversation?
 *
 * @stable
 */
export interface ConversationAccessRequest {
  readonly action: ConversationAction
  /** The tenant the identity resolver returned. The conversation is always inside it. */
  readonly tenantId: string
  /** The principal the identity resolver returned: who is asking. */
  readonly principal: string
  readonly conversationId: string
  /**
   * True when nobody has written to the conversation yet. A client picks the
   * id of a new conversation and opens its stream before the first message, so
   * a check that answers `false` here keeps the caller from starting one.
   */
  readonly isNew: boolean
  /**
   * The principal who started the conversation. Absent on a new one, and on
   * one whose first event this version of Whorl cannot read.
   */
  readonly startedBy?: string
  /**
   * The value the identity resolver returned as `hostContext`, such as the
   * signed-in user's record. An open stream is checked again with the value
   * from when it connected.
   */
  readonly hostContext?: unknown
}

/**
 * Decides whether a caller may use a conversation. Only `true` lets the request
 * through. Any other answer gets a 403, and a throw gets a 500, so a check that
 * breaks lets nobody in.
 *
 * @stable
 */
export type ConversationAccessCheck = (
  request: ConversationAccessRequest,
) => boolean | Promise<boolean>

/**
 * A `canAccess` check that keeps each conversation to the person who started
 * it. Anyone in the tenant may start a new one.
 *
 * @stable
 */
export const startedByCaller: ConversationAccessCheck = ({ isNew, startedBy, principal }) =>
  isNew || startedBy === principal
