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

import type { ContentPart, NodeId, ToolCallId } from '@rharvey/whorl-events'

/** Who the message came from. */
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

/**
 * One call the model asked for, as it sits on the assistant node that asked.
 *
 * The arguments are a `ContentPart` like any other content, which is what gives
 * them a hash, a byte count, and the drop-at-emit path a secret takes. A plain
 * string would have none of those, and `conversation-and-context.md` is explicit
 * that a credential must never reach the log through tool arguments.
 *
 * There is no `result` here. The result is a separate `tool` node under this
 * one, because the call and the answer are two facts written at two different
 * times, and a run can crash between them.
 */
export interface ToolCall {
  readonly toolCallId: ToolCallId
  /** The declared tool name. Stable across versions; renaming orphans fixtures. */
  readonly name: string
  /** JSON, inline. Arguments that never finished streaming are still recorded. */
  readonly arguments: ContentPart
}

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
  /**
   * The calls this response asked for. Assistant nodes only.
   *
   * A node may carry calls with no `tool` node under it yet, and may keep
   * carrying them forever — a suspended client-side tool, an expired call, and
   * a run interrupted mid-stream all produce exactly that shape.
   * `conversation-and-context.md` says a pairing constraint here would make the
   * honest record illegal, so the store holds it and the renderer resolves it.
   */
  readonly toolCalls?: readonly ToolCall[]
  /** Which call this answers. `tool` nodes only. */
  readonly toolCallId?: ToolCallId
  /**
   * The tool answered with a failure rather than a result. `tool` nodes only.
   *
   * The distinction is on the node because the model has to see it. A failure
   * rendered as an ordinary result is a transcript that tells the model the
   * world agreed with it.
   */
  readonly isError?: boolean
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
