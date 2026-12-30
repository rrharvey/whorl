/**
 * The conversation writer: one per conversation, and the only thing that moves
 * the head.
 *
 * Four rules hold it together.
 *
 * - **Open the log writer first, then fold.** `openWriter` mints the epoch,
 *   so any other writer's next write is rejected. Folding first leaves a window where someone
 *   else appends and the tree is born stale.
 * - **The tree is updated by the same `applyEvent` a cold reader uses.** Never
 *   by a second mutation path. The tree is a reader of the log from its first
 *   line of code.
 * - **Apply to the tree only after the flush returns.** A failed flush has to
 *   leave the head where it was.
 * - **One command at a time.** Commands queue, so the head a command checks is
 *   the head the previous one left. Checking against a tree that a flush in
 *   flight is about to change would make `expectedHeadNodeId` a coin toss.
 *
 * Every command awaits its flush. Conversation-scoped events are written to
 * disk one at a time, immediately, rather than being buffered and flushed
 * together — because a user's edit that the client shows on screen but the
 * log lost is exactly the divergence this design exists to stop.
 */

import {
  type ContentPart,
  type ConversationId,
  type ConversationScopedEvent,
  type DurableEvent,
  type EventId,
  type NodeId,
  type PrincipalId,
  type ToolCallId,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { ENVELOPE_VERSION } from '../events/envelope.js'
import { newEventId, newNodeId } from '../events/ulid.js'
import {
  type ConversationScope,
  type LogNotifier,
  type LogWriter,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { openWriter } from '../log/writer.js'
import type {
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
import { dropSecretAtEmit, tagNodeAtEmit } from './emit.js'
import {
  BRANCH_CREATED,
  CONVERSATION_AGENT_BOUND,
  CONVERSATION_AGENT_BOUND_VERSION,
  CONVERSATION_ARCHIVE_VERSION,
  CONVERSATION_ARCHIVED,
  CONVERSATION_DELETION_MARKED,
  CONVERSATION_DELETION_MARKED_VERSION,
  MESSAGE_APPENDED,
  CONVERSATION_UNARCHIVED,
  PATH_MOVED,
  TREE_EVENT_VERSIONS,
  type BranchCreatedPayload,
  type ConversationArchivePayload,
  type ConversationAgentBoundPayload,
  type ConversationDeletionMarkedPayload,
  type PathMovedPayload,
  type TreeEventType,
} from './events.js'
import { secretHasher, type SecretHasher, type SecretHashKey } from './content.js'
import { applyEvent, applyRecords, foldStream, type ConversationTree } from './fold.js'
import type { MessageNode } from './node.js'

/**
 * Settings for a {@link ConversationWriter}.
 *
 * @stable
 */
export interface ConversationWriterOptions {
  /**
   * Keys the hash left behind when a secret is dropped. Required, because the
   * only alternative is writing a plain hash that someone could undo by
   * guessing, and that would go unnoticed until it mattered.
   */
  readonly secretHashKey: SecretHashKey
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  /** Recorded on the stream, so a driver can list this person's conversations. */
  readonly principal?: PrincipalId
  /** Poked after every flush, so live readers in this process learn at once. */
  readonly notifier?: LogNotifier
}

/**
 * Builds the node a draft describes, under `parentNodeId`.
 *
 * Spread-when-set rather than keys assigned `undefined`.
 * `exactOptionalPropertyTypes` makes absent and present-undefined different
 * types, and a node carrying `toolCallId: undefined` writes a key into a
 * permanent event to say nothing.
 */
/**
 * Thrown by {@link ConversationWriter.recordEvent} when the conversation has
 * been deleted.
 *
 * The head-touching commands answer with a rejection instead. This one has no
 * result to put a rejection in, and a silent no-op would let a caller believe
 * its event is on the log.
 *
 * @stable
 */
export class ConversationDeletedError extends Error {
  override readonly name = 'ConversationDeletedError'
  readonly conversationId: ConversationId

  constructor(conversation: ConversationId) {
    super(`conversation ${conversation} was deleted and takes no more writes`)
    this.conversationId = conversation
  }
}

/** How many events one read asks for while a writer catches up. */
const CATCH_UP_BATCH = 256

/** One shared rejection: it carries nothing, so there is nothing to build per call. */
const DELETED = { ok: false, reason: 'deleted' } as const

function draftNode(draft: MessageDraft, parentNodeId: NodeId | undefined): MessageNode {
  return {
    nodeId: newNodeId(),
    role: draft.role,
    parts: draft.parts,
    ...(parentNodeId === undefined ? {} : { parentNodeId }),
    ...(draft.skills === undefined || draft.skills.length === 0 ? {} : { skills: draft.skills }),
    ...(draft.interrupted === undefined ? {} : { interrupted: true }),
    ...(draft.reasoning === undefined ? {} : { reasoning: draft.reasoning }),
    ...(draft.toolCalls === undefined ? {} : { toolCalls: draft.toolCalls }),
    ...(draft.toolCallId === undefined ? {} : { toolCallId: draft.toolCallId }),
    ...(draft.isError === undefined ? {} : { isError: draft.isError }),
    ...(draft.fromToolCall === undefined ? {} : { fromToolCall: draft.fromToolCall }),
  }
}

/**
 * The one writer for a conversation's own stream. It appends messages, branches
 * and path moves, and refuses a command whose expected head is stale.
 *
 * @stable
 */
export class ConversationWriter {
  readonly scope: ConversationScope
  readonly #log: LogWriter
  readonly #now: () => number
  readonly #hashSecret: SecretHasher
  #tree: ConversationTree
  /** The last event {@link catchUp} read, or 0 when no other writer has written. */
  #caughtUpTo = 0
  /** Serializes commands, so a head check never races a flush in flight. */
  #queue: Promise<unknown> = Promise.resolve()

  constructor(
    scope: ConversationScope,
    log: LogWriter,
    tree: ConversationTree,
    now: () => number,
    hashSecret: SecretHasher,
  ) {
    this.scope = scope
    this.#log = log
    this.#tree = tree
    this.#now = now
    this.#hashSecret = hashSecret
  }

  /** The stream this conversation's events live on. */
  get stream(): StreamId {
    return this.#log.stream
  }

  /** The tree as of the last command that landed. */
  get tree(): ConversationTree {
    return this.#tree
  }

  get head(): NodeId | undefined {
    return this.#tree.head
  }

  /** True once this conversation has been deleted. It never goes back. */
  get deleted(): boolean {
    return this.#tree.deleted
  }

  /** True while this conversation is archived. */
  get archived(): boolean {
    return this.#tree.archived
  }

  /** The agent this conversation is bound to, or undefined when it has no binding. */
  get agent(): string | undefined {
    return this.#tree.agent
  }

  /**
   * True while nothing at all is on the conversation stream. Only then can a
   * message bind the conversation, since the binding has to land at seq 1.
   */
  get empty(): boolean {
    return this.#log.bufferedSeq === 0 && this.#caughtUpTo === 0
  }

  /**
   * Appends a message under the current head, and moves the head to it.
   *
   * When the command names an agent and nothing is on the stream yet, the
   * binding goes first in the same batch and the same flush, so it lands at
   * seq 1 and a conversation is never seen with a message and no binding.
   */
  appendMessage(command: AppendMessageCommand): Promise<ApplyResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      const bound = this.#tree.agent
      if (command.agent !== undefined && bound !== undefined && bound !== command.agent) {
        return { ok: false, reason: 'other-agent', agent: bound }
      }
      const stale = this.#staleHead(command.expectedHeadNodeId)
      if (stale !== undefined) return stale

      const binding =
        command.agent !== undefined && this.empty
          ? this.#write(CONVERSATION_AGENT_BOUND, CONVERSATION_AGENT_BOUND_VERSION, command, {
              agent: command.agent,
            } satisfies ConversationAgentBoundPayload)
          : undefined
      const node = tagNodeAtEmit(draftNode(command, this.#tree.head), this.#hashSecret)
      const message = this.#stage(MESSAGE_APPENDED, command, node)
      await this.#log.flushThrough(message.seq)
      const tree = binding === undefined ? this.#tree : applyEvent(this.#tree, binding.event)
      this.#tree = applyEvent(tree, message.event)
      return { ok: true, head: node.nodeId, seq: message.seq, eventId: message.event.id }
    })
  }

  /**
   * Cuts a branch at an older node and appends the first message on it.
   *
   * Both events go in one batch and one flush, so a fork costs one fsync. A
   * crash between them cannot happen, but a torn write would leave
   * `branch.created` alone — which the fold reads as a fork point with nothing
   * on it, and nothing downstream changes.
   */
  createBranch(command: CreateBranchCommand): Promise<ApplyResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      const stale = this.#staleHead(command.expectedHeadNodeId)
      if (stale !== undefined) return stale
      this.#requireNode(command.fromNodeId, 'fromNodeId')

      const payload: BranchCreatedPayload = {
        fromNodeId: command.fromNodeId,
        reason: command.reason,
      }
      const branch = this.#stage(BRANCH_CREATED, command, payload)
      const node = tagNodeAtEmit(draftNode(command, command.fromNodeId), this.#hashSecret)
      const message = this.#stage(MESSAGE_APPENDED, command, node)

      await this.#log.flushThrough(message.seq)
      this.#tree = applyEvent(applyEvent(this.#tree, branch.event), message.event)
      // The message, not the branch. The head is what a caller attributes work
      // to, and `branch.created` moves nothing.
      return { ok: true, head: node.nodeId, seq: message.seq, eventId: message.event.id }
    })
  }

  /** Moves the head without appending anything. */
  movePath(command: MovePathCommand): Promise<ApplyResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      const stale = this.#staleHead(command.expectedHeadNodeId)
      if (stale !== undefined) return stale
      this.#requireNode(command.toNodeId, 'toNodeId')

      const from = this.#tree.head
      const payload: PathMovedPayload =
        from === undefined
          ? { toNodeId: command.toNodeId }
          : { fromNodeId: from, toNodeId: command.toNodeId }
      const moved = this.#stage(PATH_MOVED, command, payload)
      await this.#log.flushThrough(moved.seq)
      this.#tree = applyEvent(this.#tree, moved.event)
      return { ok: true, head: command.toNodeId, seq: moved.seq, eventId: moved.event.id }
    })
  }

  /**
   * Deletes the conversation. Every write after this one is refused, and the
   * bytes go once every registered reader has folded past it.
   *
   * The refusal is the point, not politeness about a deleted conversation.
   * Destruction waits for readers to reach the end of every stream, and a
   * stream that keeps growing has no end to reach.
   */
  markDeleted(command: MarkDeletedCommand): Promise<MarkDeletedResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      const payload: ConversationDeletionMarkedPayload = { reason: command.reason }
      const marked = this.#write(
        CONVERSATION_DELETION_MARKED,
        CONVERSATION_DELETION_MARKED_VERSION,
        command,
        payload,
      )
      await this.#log.flushThrough(marked.seq)
      this.#tree = applyEvent(this.#tree, marked.event)
      return { ok: true, seq: marked.seq, eventId: marked.event.id }
    })
  }

  /**
   * Archives the conversation, so a listing leaves it out unless asked.
   *
   * Archiving changes nothing else. The conversation still takes messages and
   * runs, and {@link unarchive} undoes it at any time. Whether a new message
   * should bring a conversation back is the host's choice, so this writer
   * never unarchives on its own.
   */
  archive(command: CommandContext): Promise<ArchiveResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      if (this.#tree.archived) return { ok: false, reason: 'already-archived' }
      return this.#writeArchive(CONVERSATION_ARCHIVED, command)
    })
  }

  /** Unarchives the conversation, so listings show it again. */
  unarchive(command: CommandContext): Promise<ArchiveResult> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) return DELETED
      if (!this.#tree.archived) return { ok: false, reason: 'not-archived' }
      return this.#writeArchive(CONVERSATION_UNARCHIVED, command)
    })
  }

  async #writeArchive(
    type: typeof CONVERSATION_ARCHIVED | typeof CONVERSATION_UNARCHIVED,
    command: CommandContext,
  ): Promise<ArchiveResult> {
    const payload: ConversationArchivePayload = {}
    const written = this.#write(type, CONVERSATION_ARCHIVE_VERSION, command, payload)
    await this.#log.flushThrough(written.seq)
    this.#tree = applyEvent(this.#tree, written.event)
    return { ok: true, seq: written.seq, eventId: written.event.id }
  }

  /**
   * Drops a secret out of one piece of content, for a caller assembling a
   * payload for {@link recordEvent}.
   *
   * `appendMessage` and `createBranch` do this to every part they carry.
   * `recordEvent` cannot: its payload is a shape this package does not know, so
   * it cannot find the content inside one. A caller putting content in such a
   * payload has to hand it through here, or nothing drops it.
   *
   * Only the dropping half, not the tagging half. What a piece of content *is*
   * depends on the payload it sits in, which is the caller's knowledge, not
   * this writer's.
   */
  dropIfSecret(part: ContentPart): ContentPart {
    return dropSecretAtEmit(part, this.#hashSecret)
  }

  /**
   * Writes one conversation-scoped event that is not a tree event.
   *
   * It never touches `#tree` and takes no `expectedHeadNodeId`, because it
   * does not move the head — `applyEvent` and the stale-head check are for
   * the three commands above, which are the tree events. This is the seam
   * for everything else that has to land on the conversation stream, tier-1
   * sync like every other conversation-scoped write, starting with
   * `tool.call.expired`: its type lives in `@rharvey/whorl/run`, which this
   * package must not depend on, so the caller supplies `type` and `version`
   * rather than this package knowing every event it might ever be asked to
   * record.
   *
   * `refs.toolCallId` puts a tool call's id on the event, for an event about
   * one call such as `tool.call.expired`.
   *
   * Throws on a deleted conversation, where the three commands return a
   * rejection. There is no result here to carry one — this hands back what it
   * wrote, and it wrote nothing. A caller whose write was already best-effort,
   * like the marker that says which run a conversation is following, catches it
   * and carries on.
   */
  recordEvent(
    type: string,
    version: number,
    payload: unknown,
    context: CommandContext,
    refs: { readonly toolCallId?: ToolCallId } = {},
  ): Promise<{ readonly seq: number; readonly eventId: EventId }> {
    return this.#serialize(async () => {
      if (this.#tree.deleted) throw new ConversationDeletedError(this.scope.conversationId)
      const staged = this.#write(type, version, context, payload, refs)
      await this.#log.flushThrough(staged.seq)
      return { seq: staged.seq, eventId: staged.event.id }
    })
  }

  /**
   * Reads what another writer has added to this conversation since this one
   * last looked, and answers whether there was anything. `driver` is the one
   * this conversation was opened on.
   *
   * A writer decides from its own copy of the conversation. Once another
   * process opens the conversation and writes to it, that copy is out of date,
   * and a refusal decided from it may be wrong. So a caller that keeps a writer
   * open calls this after a refusal, and runs the command once more when it
   * answers true.
   *
   * It does not take the conversation back. The other process can still write,
   * and a write from this one is still rejected with a `StaleEpochError`, which
   * is the sign to open the conversation again.
   */
  catchUp(driver: StorageDriver): Promise<boolean> {
    // In line with the commands, so an event this writer has on its way to disk
    // is never taken for someone else's.
    return this.#serialize(async () => {
      const known = Math.max(this.#log.durableSeq, this.#caughtUpTo)
      let last = known
      for (;;) {
        // Each read starts where the last one ended, so these cannot run in parallel.
        // oxlint-disable-next-line eslint/no-await-in-loop
        const batch = await driver.read(this.stream, last + 1, CATCH_UP_BATCH)
        this.#tree = applyRecords(this.#tree, batch)
        last = batch.at(-1)?.seq ?? last
        if (batch.length < CATCH_UP_BATCH) break
      }
      if (last === known) return false
      this.#caughtUpTo = last
      return true
    })
  }

  /** Flushes what is buffered and releases the stream. */
  async close(): Promise<void> {
    await this.#log.close()
  }

  #serialize<T>(run: () => Promise<T>): Promise<T> {
    // `then(run, run)` rather than `then(run)`: an earlier command's rejection
    // belongs to whoever awaited it, and must not skip this one's turn in line.
    const queued = this.#queue.then(run, run)
    this.#queue = queued.catch(() => {})
    return queued
  }

  /** Checks the caller's expected head against the real one. Undefined means the caller was right. */
  #staleHead(expected: NodeId | undefined): ApplyResult | undefined {
    if (expected === this.#tree.head) return undefined
    return { ok: false, reason: 'stale-head', actualHead: this.#tree.head }
  }

  /**
   * Throws rather than rejecting. The tree is append-only, so a node a caller
   * ever saw is still here. Naming one that is not is a bug in the caller, not
   * a race it lost.
   */
  #requireNode(node: NodeId, field: string): void {
    if (!this.#tree.nodes.has(node)) {
      throw new TypeError(`${field} ${node} is not a node in this conversation`)
    }
  }

  /** Buffers one tree event, at the version `TREE_EVENT_VERSIONS` names for it. */
  #stage(
    type: TreeEventType,
    context: CommandContext,
    payload: unknown,
  ): { readonly seq: number; readonly event: DurableEvent } {
    return this.#write(type, TREE_EVENT_VERSIONS[type], context, payload)
  }

  /**
   * Buffers one conversation-scoped event and hands back the object that was
   * written.
   *
   * The envelope is minted inside the log writer's callback, because `seq` lives
   * inside the bytes it numbers. `type` and `version` are generic rather than
   * `TreeEventType`-bound, which is what lets {@link recordEvent} share this
   * with the three tree commands.
   */
  #write(
    type: string,
    version: number,
    context: CommandContext,
    payload: unknown,
    refs: { readonly toolCallId?: ToolCallId } = {},
  ): { readonly seq: number; readonly event: DurableEvent } {
    const minted: DurableEvent[] = []
    const seq = this.#log.append((assigned) => {
      const event = this.#envelope(type, version, context, payload, assigned, refs)
      minted.push(event)
      return encodeEvent(event)
    })
    const event = minted[0]
    if (event === undefined) {
      throw new TypeError('the log writer did not mint the event')
    }
    return { seq, event }
  }

  #envelope(
    type: string,
    version: number,
    context: CommandContext,
    payload: unknown,
    seq: number,
    refs: { readonly toolCallId?: ToolCallId },
  ): ConversationScopedEvent {
    const event: ConversationScopedEvent = {
      id: newEventId(),
      type,
      ev: ENVELOPE_VERSION,
      v: version,
      conversationId: this.scope.conversationId,
      ts: this.#now(),
      traceId: context.traceId,
      tenantId: this.scope.tenantId,
      initiator: context.initiator,
      principal: context.principal,
      durability: 'durable',
      seq,
      payload,
      ...(refs.toolCallId === undefined ? {} : { toolCallId: refs.toolCallId }),
    }
    // `runId` stays absent, which is what makes the event conversation-scoped.
    return context.causedBy === undefined ? event : { ...event, causedBy: context.causedBy }
  }
}

/**
 * Opens a conversation for writing and folds its tree.
 *
 * The order matters and is not an implementation detail. `openWriter` mints the
 * epoch first, so any other writer's next write is rejected, so nothing can append between the fold
 * and the first command.
 *
 * @stable
 */
export async function openConversation(
  driver: StorageDriver,
  scope: ConversationScope,
  options: ConversationWriterOptions,
): Promise<ConversationWriter> {
  // Built before anything is opened, so a bad key is a startup failure rather
  // than a surprise on the rare path that drops a secret.
  const hashSecret = secretHasher(options.secretHashKey)
  const stream: StreamId = {
    scope: 'conversation',
    tenantId: scope.tenantId,
    conversationId: scope.conversationId,
  }
  const log = await openWriter(driver, stream, {
    ...(options.principal === undefined ? {} : { principal: options.principal }),
    ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
  })
  const tree = await foldStream(driver, stream, log.durableSeq)
  return new ConversationWriter(scope, log, tree, options.now ?? Date.now, hashSecret)
}
