/**
 * One node in the conversation tree.
 *
 * The tree is append-only. An edit, a regeneration, a retry, and a fork are all
 * the same move: a new node under an older parent, plus a head that now points
 * at it. Nothing is ever rewritten, so "what did the user actually see" stays
 * answerable long after they moved on.
 *
 * This type is also the payload of `message.appended`. The conversation store
 * rebuilds its whole state by reading that one event type back — it never
 * accumulates streaming deltas — so the event has to carry the complete node.
 * Two separate types would mean two things to keep in step.
 */

import type { ContentPart, NodeId, ToolCallId } from '../events/index.js'

/**
 * Who the message came from.
 *
 * @stable
 */
export type MessageRole = 'user' | 'assistant' | 'system' | 'tool'

/**
 * One call the model asked for, as it sits on the assistant node that asked.
 *
 * The arguments are a `ContentPart` like any other content, which is what gives
 * them a hash, a byte count, and the drop-at-emit path a secret takes. A plain
 * string would have none of those. That matters because a credential must
 * never end up in a tool call's arguments — tools are supposed to get secrets
 * from host configuration when they run, not from the model — so there has to
 * be a way to catch and drop one here if it slips through anyway.
 *
 * There is no `result` here. The result is a separate `tool` node under this
 * one, because the call and the answer are two facts written at two different
 * times, and a run can crash between them.
 *
 * @stable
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
 * continue. It lives on the node itself, not just in a separate log of
 * telemetry, because without it a later turn cannot be sent back to that
 * provider at all — losing it breaks resuming the conversation, not just the
 * observability trail.
 *
 * The block is opaque to the framework and is stored as an `internal`-tagged
 * `ContentPart`. The slot names one provider rather than holding a map, because
 * one message comes from one provider. A block minted by one provider is
 * meaningless to another.
 *
 * @stable
 */
export interface ProviderReasoning {
  readonly provider: string
  readonly block: ContentPart
}

/**
 * A skill a person called with a message.
 *
 * @stable
 */
export interface CalledSkill {
  readonly name: string
  /** The version of the instructions, as the skill's `<skill>` tag gives it. */
  readonly version: string
  /**
   * The skill's instructions inside its `<skill>` tag, as they stood when the
   * message was sent. Absent when the same version was already loaded earlier
   * in the conversation, so the text is not repeated.
   */
  readonly content?: ContentPart
}

/**
 * One message in the conversation tree, with a link to its parent message.
 *
 * @stable
 */
export interface MessageNode {
  readonly nodeId: NodeId
  /** Absent on a root — the first message in the conversation, or the first on a fork. */
  readonly parentNodeId?: NodeId
  readonly role: MessageRole
  readonly parts: readonly ContentPart[]
  /**
   * The skill the person called with this message, which makes the message's
   * text the skill's arguments. User nodes only. The host writes it from its
   * own list of skills, and never from text a client sent, so the model can
   * be told to follow it.
   */
  readonly skill?: CalledSkill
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
   * If the store required every call to already have a matching result, it
   * could never save this shape honestly. So the store just holds whatever
   * actually happened, and it is up to whatever renders the conversation
   * (for the model, or for the user) to decide how to handle a call with no
   * result yet.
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
  /**
   * The tool call whose result supplied this answer's text. Assistant nodes
   * only. Set when a tool ended the turn with text the host wrote, so no model
   * wrote this message and no model response sits behind it on the run.
   *
   * A separate field from `toolCallId` on purpose. `toolCallId` marks a node
   * as the result that pairs with a call, and this node is not that result.
   */
  readonly fromToolCall?: ToolCallId
}

/**
 * Why a branch was cut. Audit reads this to answer questions like "the user
 * edited this message and regenerated" — the four values below are the whole
 * set of possible answers.
 *
 * A closed set, fixed before the first event. The four moves that fork a tree
 * are all the same write, so the reason is the only thing that tells them apart
 * afterwards.
 *
 * @stable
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
