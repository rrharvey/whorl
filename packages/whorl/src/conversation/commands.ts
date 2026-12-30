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
} from '../events/index.js'
import type { DeletionReason } from './events.js'
import type { CalledSkill, BranchReason, MessageRole, ProviderReasoning, ToolCall } from './node.js'

/**
 * Who is acting and under what trace. Every command carries it.
 *
 * @stable
 */
export interface CommandContext {
  readonly traceId: TraceId
  readonly initiator: Initiator
  /** Always a stand-in id the host issued, never a raw identity. */
  readonly principal: PrincipalId
  /** The event that triggered this command, when there is one. */
  readonly causedBy?: EventId
}

/**
 * A message before it has a node id. The writer mints that.
 *
 * @stable
 */
export interface MessageDraft {
  readonly role: MessageRole
  readonly parts: readonly ContentPart[]
  /**
   * The skills the person called with this message, as `callableSkills.call`
   * on the agent's run options returns them. User drafts only.
   */
  readonly skills?: readonly CalledSkill[]
  /** The run was cancelled or failed part-way through this message. */
  readonly interrupted?: boolean
  readonly reasoning?: ProviderReasoning
  /** The calls this response asked for. Assistant drafts only. */
  readonly toolCalls?: readonly ToolCall[]
  /** Which call this answers. `tool` drafts only. */
  readonly toolCallId?: ToolCallId
  /** The tool answered with a failure. `tool` drafts only. */
  readonly isError?: boolean
  /** The call whose result wrote this answer, when no model did. Assistant drafts only. */
  readonly fromToolCall?: ToolCallId
}

interface HeadGuarded {
  /** The head the caller believes in. `undefined` claims the conversation is empty. */
  readonly expectedHeadNodeId: NodeId | undefined
}

/**
 * The normal send: a message under the current head.
 *
 * @stable
 */
export interface AppendMessageCommand extends CommandContext, MessageDraft, HeadGuarded {
  /**
   * The agent this message is for.
   *
   * On an empty conversation it binds the conversation to that agent: a
   * `conversation.agent.bound` event goes in the same batch as the message, at
   * seq 1. On a conversation bound to another agent the message is refused with
   * `other-agent`. On a conversation that already has messages and no binding
   * it is accepted and binds nothing, because only seq 1 may hold a binding.
   * Leave it out and no binding is written or checked.
   */
  readonly agent?: string
}

/**
 * A fork at an older node, plus the first message on it.
 *
 * The two go together. A branch with no node on it is not something the tree can
 * hold, and moving to a node that already exists is {@link MovePathCommand}.
 *
 * @stable
 */
export interface CreateBranchCommand extends CommandContext, MessageDraft, HeadGuarded {
  readonly fromNodeId: NodeId
  readonly reason: BranchReason
}

/**
 * The head moves and nothing is appended: a rewind, or a switch between branches.
 *
 * @stable
 */
export interface MovePathCommand extends CommandContext, HeadGuarded {
  readonly toNodeId: NodeId
}

/**
 * Deletes the conversation. It closes to every write from here, and the bytes
 * go once every registered reader has folded past this point.
 *
 * No `expectedHeadNodeId`, because it does not touch the head and a deletion
 * is not a claim about where the conversation got to. Marking one that is
 * already marked is answered as `deleted` rather than written twice.
 *
 * @stable
 */
export interface MarkDeletedCommand extends CommandContext {
  readonly reason: DeletionReason
}

/**
 * What a command answers with.
 *
 * A rejection is just returned to the caller as a value; it is not written to
 * the log as an event. There is no event type defined for "this command was
 * rejected" yet, and adding one is a bigger design decision than it sounds —
 * better made once there is an audit trail that would actually read it. For
 * `deleted` there is a second reason not to write one: an event saying the
 * conversation is closed to writes would itself be a write, and it would be
 * destroyed along with everything else soon enough.
 *
 * Three ways to lose. A stale head says try again from the head you were given.
 * A deleted conversation says stop. It is not coming back, and nothing the
 * caller does will change that. A conversation bound to another agent says send
 * this message to that agent instead. Only `appendMessage` answers with that
 * one, since only it names an agent.
 *
 * @stable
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
  | {
      readonly ok: false
      readonly reason: 'deleted'
    }
  | {
      readonly ok: false
      readonly reason: 'other-agent'
      /** The agent the conversation is bound to. */
      readonly agent: string
    }

/**
 * What {@link MarkDeletedCommand} answers with.
 *
 * Its own type rather than {@link ApplyResult}, because a successful mark has
 * no head to report: it does not move one, and a conversation can be deleted
 * before anything was ever said in it.
 *
 * Marking an already-marked conversation is `deleted`, not an error. Two
 * requests to delete the same thing are not a conflict, and the second one
 * still gets what it asked for.
 *
 * @stable
 */
export type MarkDeletedResult =
  | {
      readonly ok: true
      readonly seq: number
      readonly eventId: EventId
    }
  | {
      readonly ok: false
      readonly reason: 'deleted'
    }

/**
 * What `archive` and `unarchive` answer with.
 *
 * Archiving a conversation that is already archived writes nothing and answers
 * `already-archived`, and unarchiving one that is not archived answers
 * `not-archived`. Neither is an error: the conversation is already where the
 * caller wanted it. A deleted conversation takes no writes, so both answer
 * `deleted`.
 *
 * @stable
 */
export type ArchiveResult =
  | {
      readonly ok: true
      readonly seq: number
      readonly eventId: EventId
    }
  | {
      readonly ok: false
      readonly reason: 'already-archived' | 'not-archived' | 'deleted'
    }
