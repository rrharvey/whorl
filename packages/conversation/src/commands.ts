/**
 * The three commands that touch the head, and what they answer with.
 *
 * Each carries `expectedHeadNodeId`: the head the caller believed it was writing
 * to. Two tabs open on the same conversation, a human taking over from an
 * agent, and a suspended run resuming while the user rewinds are all races on
 * the same pointer. The rule for all of them is optimistic concurrency —
 * match, apply; mismatch, reject with the actual head.
 *
 * The field is typed `NodeId | undefined` on a *required* key, so a caller has
 * to write it. `undefined` is a claim, not an omission: it says "I believe this
 * conversation is empty".
 */

import type {
  ContentPart,
  EventId,
  Initiator,
  NodeId,
  PrincipalId,
  ToolCallId,
  TraceId,
} from '@rharvey/whorl-events'
import type { BranchReason, MessageRole, ProviderReasoning, ToolCall } from './node.js'

/** Who is acting and under what trace. Every command carries it. */
export interface CommandContext {
  readonly traceId: TraceId
  readonly initiator: Initiator
  /** Always a host-issued pseudonym, never a raw identity. */
  readonly principal: PrincipalId
  /** The event that triggered this command, when there is one. */
  readonly causedBy?: EventId
}

/** A message before it has a node id. The writer mints that. */
export interface MessageDraft {
  readonly role: MessageRole
  readonly parts: readonly ContentPart[]
  /** The run was cancelled or failed part-way through this message. */
  readonly interrupted?: boolean
  readonly reasoning?: ProviderReasoning
  /** The calls this response asked for. Assistant drafts only. */
  readonly toolCalls?: readonly ToolCall[]
  /** Which call this answers. `tool` drafts only. */
  readonly toolCallId?: ToolCallId
  /** The tool answered with a failure. `tool` drafts only. */
  readonly isError?: boolean
}

interface HeadGuarded {
  /** The head the caller believes in. `undefined` claims the conversation is empty. */
  readonly expectedHeadNodeId: NodeId | undefined
}

/** The normal send: a message under the current head. */
export interface AppendMessageCommand extends CommandContext, MessageDraft, HeadGuarded {}

/**
 * A fork at an older node, plus the first message on it.
 *
 * The two go together. A branch with no node on it is not something the tree can
 * hold, and moving to a node that already exists is {@link MovePathCommand}.
 */
export interface CreateBranchCommand extends CommandContext, MessageDraft, HeadGuarded {
  readonly fromNodeId: NodeId
  readonly reason: BranchReason
}

/** The head moves and nothing is appended: a rewind, or a switch between branches. */
export interface MovePathCommand extends CommandContext, HeadGuarded {
  readonly toNodeId: NodeId
}

/**
 * What a command answers with.
 *
 * A rejection is just returned to the caller as a value; it is not written to
 * the log as an event. There is no event type defined for "this command was
 * rejected" yet, and adding one is a bigger design decision than it sounds —
 * better made once there is an audit trail that would actually read it.
 */
export type ApplyResult =
  | {
      readonly ok: true
      readonly head: NodeId
      readonly seq: number
      /**
       * The event this command wrote — the one that moved the head, when it
       * wrote two. A caller with work to attribute points `causedBy` at it, and
       * nothing else in the return value can be turned into an event id.
       */
      readonly eventId: EventId
    }
  | {
      readonly ok: false
      readonly reason: 'stale-head'
      /** What the head actually is, so the loser refreshes instead of guessing. */
      readonly actualHead: NodeId | undefined
    }
