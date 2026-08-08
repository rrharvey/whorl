/**
 * One node in the conversation tree.
 *
 * The tree is append-only. An edit, a regeneration, a retry, and a fork are all
 * the same move: a new node under an older parent, plus a head that now points
 * at it. Nothing is ever rewritten, so "what did the user actually see" stays
 * answerable long after they moved on.
 *
 * This type is also the payload of `message.appended`. The taxonomy says the
 * conversation store builds state from that event alone, so the event has to
 * carry the whole node. Two types would mean two things to keep in step.
 */

import type { ContentPart, NodeId } from '@rharvey/whorl-events'

/** Who the message came from. */
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

/**
 * Signed reasoning the provider hands back and demands back verbatim to
 * continue. docs/conversation-and-context.md argues why it lives on the node.
 *
 * The block is opaque to the framework and is stored as an `internal`-tagged
 * `ContentPart`. The slot names one provider rather than holding a map, because
 * one message comes from one provider. A block minted by one provider is
 * meaningless to another.
 */
export interface ProviderReasoning {
  readonly provider: string
  readonly block: ContentPart
}

export interface MessageNode {
  readonly nodeId: NodeId
  /** Absent on a root — the first message in the conversation, or the first on a fork. */
  readonly parentNodeId?: NodeId
  readonly role: MessageRole
  readonly parts: readonly ContentPart[]
  /**
   * The run was cancelled or failed part-way through this message. The node
   * stays, because partial output the user already read is a fact.
   */
  readonly interrupted?: boolean
  readonly reasoning?: ProviderReasoning
}

/**
 * Why a branch was cut. Audit reads this to answer "the user edited this message
 * and regenerated" (see the taxonomy's type list).
 *
 * A closed set, fixed before the first event. The four moves that fork a tree
 * are all the same write, so the reason is the only thing that tells them apart
 * afterwards.
 */
export type BranchReason =
  /** The user changed an earlier message and sent it again. */
  | 'edit'
  /** Same input, another answer wanted. */
  | 'regenerate'
  /** The previous attempt failed and is being tried again. */
  | 'retry'
  /** A deliberate second line of conversation from an earlier point. */
  | 'fork'
