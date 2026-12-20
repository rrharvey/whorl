/**
 * The tree, as a fold over the log.
 *
 * The tree is a reader of the log, never a store that also emits events. That
 * ordering is the whole point: if state were built any other way, a resumed
 * process and a live one could disagree, and only one of them would be right.
 * `ConversationWriter` folds with the same {@link applyEvent} a cold reader
 * uses, so there is one code path and nothing to keep in step.
 *
 * {@link applyEvent} is pure and total. It never throws on log data, and it
 * ignores an event it cannot apply. This is not just politeness about bad
 * data: it is what lets a newer event type or a newer field be added later
 * without breaking a reader built before that change existed — an older
 * reader just skips what it does not recognize. It also means a fold that hit
 * one bad record could still read everything after it.
 */

import { nodeId, type DurableEvent, type NodeId } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { LogRecord, StorageDriver, StreamId } from '../log/index.js'
import {
  BRANCH_CREATED,
  CONVERSATION_AGENT_BOUND,
  CONVERSATION_ARCHIVED,
  CONVERSATION_DELETION_MARKED,
  CONVERSATION_UNARCHIVED,
  MESSAGE_APPENDED,
  PATH_MOVED,
} from './events.js'
import type { MessageNode } from './node.js'

/**
 * Where a fork was cut, and why.
 *
 * @stable
 */
export interface BranchPoint {
  readonly fromNodeId: NodeId
  /**
   * A `BranchReason` is what this build writes. A newer producer may write one
   * this build does not know, and it is kept verbatim rather than dropped.
   */
  readonly reason: string
}

/**
 * The conversation as the log records it: every message node, how they connect,
 * the head, and whether it is archived or marked deleted.
 *
 * @stable
 */
export interface ConversationTree {
  readonly nodes: ReadonlyMap<NodeId, MessageNode>
  /** Parent to its children, in the order they were appended. */
  readonly children: ReadonlyMap<NodeId, readonly NodeId[]>
  /** Descriptive. The forks themselves are already visible as a node with two children. */
  readonly branches: readonly BranchPoint[]
  /** Nodes with no parent, in the order they were appended. */
  readonly roots: readonly NodeId[]
  /** The current-path pointer. Undefined until the first message lands. */
  readonly head: NodeId | undefined
  /**
   * The conversation was deleted, so it is closed to every write.
   *
   * Not tree shape, but it is folded from the same stream and every writer has
   * to know it, so it rides here rather than in a second fold nobody would
   * remember to run. Once true it stays true: nothing un-deletes a
   * conversation, and the bytes are going.
   */
  readonly deleted: boolean
  /**
   * When the deletion mark was written, off its envelope. Absent exactly when
   * `deleted` is false — the two are set together and neither is ever set
   * alone.
   *
   * It is here because destruction needs to know how long a deletion has been
   * waiting, and the mark's own timestamp is the only clock that answers that
   * without a new field on a permanent event. If two marks somehow reached the
   * stream, this is the first one's: the wait started then.
   */
  readonly deletedAt?: number
  /**
   * The conversation is archived, so a listing leaves it out unless asked. Set
   * by whichever of `conversation.archived` and `conversation.unarchived` came
   * last. It changes nothing else: an archived conversation still takes
   * messages and runs, and its messages still reach the model.
   */
  readonly archived: boolean
  /**
   * The agent this conversation is bound to, off the `conversation.agent.bound`
   * event at seq 1. Absent for a conversation that was never bound.
   *
   * Not tree shape either. It rides here for the reason `deleted` does: every
   * writer has to know it before it accepts a message.
   */
  readonly agent?: string
}

/**
 * The tree of a conversation with no events.
 *
 * @advanced
 */
export const EMPTY_TREE: ConversationTree = {
  nodes: new Map(),
  children: new Map(),
  branches: [],
  roots: [],
  head: undefined,
  deleted: false,
  archived: false,
}

const ROLES = new Set<string>(['user', 'assistant', 'system', 'tool'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/**
 * Checks the fields the tree's shape depends on, and nothing else. Content
 * parts are handed on untouched, because a fold that rejected a part shape it
 * did not recognize would drop a whole message over a field it never reads.
 */
function readMessageNode(payload: unknown): MessageNode | undefined {
  if (!isRecord(payload)) return undefined
  if (!isNonEmptyString(payload['nodeId'])) return undefined
  if (payload['parentNodeId'] !== undefined && !isNonEmptyString(payload['parentNodeId'])) {
    return undefined
  }
  if (typeof payload['role'] !== 'string' || !ROLES.has(payload['role'])) return undefined
  if (!Array.isArray(payload['parts'])) return undefined
  // Same reference, like `parseEnvelope`, so a field a newer producer added
  // survives into the tree instead of being quietly rebuilt away.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return payload as unknown as MessageNode
}

function applyMessageAppended(tree: ConversationTree, payload: unknown): ConversationTree {
  const node = readMessageNode(payload)
  if (node === undefined) return tree
  // A replayed or duplicated record must not append the node twice.
  if (tree.nodes.has(node.nodeId)) return tree
  const parent = node.parentNodeId
  if (parent !== undefined && !tree.nodes.has(parent)) return tree

  const children = new Map(tree.children)
  if (parent !== undefined) {
    children.set(parent, [...(children.get(parent) ?? []), node.nodeId])
  }
  return {
    ...tree,
    nodes: new Map(tree.nodes).set(node.nodeId, node),
    children,
    roots: parent === undefined ? [...tree.roots, node.nodeId] : tree.roots,
    // The append moves the head. A normal send is one event, not two.
    head: node.nodeId,
  }
}

function applyBranchCreated(tree: ConversationTree, payload: unknown): ConversationTree {
  if (!isRecord(payload)) return tree
  const from = payload['fromNodeId']
  const reason = payload['reason']
  if (!isNonEmptyString(from) || !isNonEmptyString(reason)) return tree
  const fromNodeId = nodeId(from)
  if (!tree.nodes.has(fromNodeId)) return tree
  // Records the fork point and moves nothing. The `message.appended` that
  // follows is what moves the head.
  return { ...tree, branches: [...tree.branches, { fromNodeId, reason }] }
}

function applyPathMoved(tree: ConversationTree, payload: unknown): ConversationTree {
  if (!isRecord(payload)) return tree
  const to = payload['toNodeId']
  if (!isNonEmptyString(to)) return tree
  const toNodeId = nodeId(to)
  if (!tree.nodes.has(toNodeId)) return tree
  return { ...tree, head: toNodeId }
}

/**
 * Takes the binding only from seq 1, where the writer puts it. A binding
 * anywhere else came from no writer of this package, and honoring it would let
 * a late event move a conversation from one agent to another.
 */
function applyAgentBound(tree: ConversationTree, event: DurableEvent): ConversationTree {
  if (event.seq !== 1 || tree.agent !== undefined) return tree
  const payload = event.payload
  if (!isRecord(payload)) return tree
  const agent = payload['agent']
  if (!isNonEmptyString(agent)) return tree
  return { ...tree, agent }
}

/**
 * Folds one durable event into the tree, returning the tree it produces.
 *
 * Returns the tree it was given when the event does not apply: an unknown type,
 * a duplicate node, a parent that is not here yet, a move to a node that does
 * not exist.
 *
 * @advanced
 */
export function applyEvent(tree: ConversationTree, event: DurableEvent): ConversationTree {
  switch (event.type) {
    case MESSAGE_APPENDED:
      return applyMessageAppended(tree, event.payload)
    case BRANCH_CREATED:
      return applyBranchCreated(tree, event.payload)
    case PATH_MOVED:
      return applyPathMoved(tree, event.payload)
    case CONVERSATION_DELETION_MARKED:
      // No payload check. Every field on this event says why it happened, and
      // none of them says whether it happened — the type alone does that, so a
      // payload this build cannot read must not turn into "not deleted".
      // `ts` is off the envelope, which the parser has already checked, so
      // reading it here needs no more trust than the type name did.
      return tree.deleted ? tree : { ...tree, deleted: true, deletedAt: event.ts }
    case CONVERSATION_AGENT_BOUND:
      return applyAgentBound(tree, event)
    // No payload to check, for the reason the deletion mark gives: the type
    // alone says what happened.
    case CONVERSATION_ARCHIVED:
      return tree.archived ? tree : { ...tree, archived: true }
    case CONVERSATION_UNARCHIVED:
      return tree.archived ? { ...tree, archived: false } : tree
    default:
      return tree
  }
}

/**
 * Folds a batch of records, skipping any this build cannot read.
 *
 * @internal
 */
export function applyRecords(
  tree: ConversationTree,
  records: readonly LogRecord[],
): ConversationTree {
  let next = tree
  for (const record of records) {
    const decoded = decodeEvent(record.bytes)
    if (!decoded.ok) continue
    const event = decoded.value
    // Transient events never enter the log, so one here is a driver's mistake.
    if (event.durability !== 'durable') continue
    next = applyEvent(next, event)
  }
  return next
}

/**
 * Reads a stream from the start and folds it, stopping after `through`.
 *
 * Pages until a short batch comes back, the same loop `readAll` in
 * `@rrharvey/whorl-testing` uses. There is no checkpoint here yet; a
 * conversation is small enough to fold whole, and `saveCheckpoint` is for
 * projections that span every stream in a tenant.
 *
 * @advanced
 */
export async function foldStream(
  driver: StorageDriver,
  stream: StreamId,
  through: number = Number.MAX_SAFE_INTEGER,
  batchSize = 256,
): Promise<ConversationTree> {
  let tree = EMPTY_TREE
  let fromSeq = 1
  for (;;) {
    // Paging: each read starts where the last one ended, so these cannot run
    // in parallel.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const batch = await driver.read(stream, fromSeq, batchSize)
    const wanted = batch.filter((record) => record.seq <= through)
    tree = applyRecords(tree, wanted)
    if (wanted.length < batch.length || batch.length < batchSize) return tree
    fromSeq = (batch.at(-1)?.seq ?? fromSeq) + 1
  }
}

/**
 * The messages from a root down to `node`, oldest first. Empty when the node is
 * not in the tree.
 *
 * This is what a model context assembly walks. It follows `parentNodeId`, so it
 * gives the one line of conversation that led here and none of the branches
 * that were abandoned along the way.
 *
 * @stable
 */
export function pathTo(tree: ConversationTree, node: NodeId | undefined): readonly MessageNode[] {
  const path: MessageNode[] = []
  let cursor = node
  const seen = new Set<NodeId>()
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor)
    const found = tree.nodes.get(cursor)
    if (found === undefined) break
    path.push(found)
    cursor = found.parentNodeId
  }
  return path.toReversed()
}

/**
 * The path down to the head. Empty until the first message lands.
 *
 * @stable
 */
export function currentPath(tree: ConversationTree): readonly MessageNode[] {
  return pathTo(tree, tree.head)
}

/**
 * Keeps only the items anchored to a node on the path leading to
 * `viewpoint`, and puts them in the same order as that path — the oldest
 * node's items first. Two items anchored to the same node keep whatever
 * order they were passed in. An item with no anchor at all is always kept,
 * sorted before every anchored item — the same way a `path.moved` event with
 * no `fromNodeId` means "the conversation was empty yet," this means "this
 * applies from the very start."
 *
 * Why this matters: something written elsewhere in this codebase — for
 * example, a change to a slot's state — records which node was the current
 * head at the moment it was written. That is different from just recording
 * when it was written. If someone forks the conversation from an older
 * point, changes made after that point, on the branch that's no longer
 * being used, should not apply anymore. Sorting by "when it was written"
 * would wrongly include those changes; sorting by "which node it was
 * anchored to, and is that node still on the path" gets it right.
 *
 * This function does not need to know what an item actually is, only that
 * it has an `anchor` field — so code that isn't allowed to depend on
 * whichever package defines that item's full type can still use this.
 *
 * @internal
 */
export function selectByPath<T extends { readonly anchor?: NodeId }>(
  tree: ConversationTree,
  viewpoint: NodeId | undefined,
  items: readonly T[],
): readonly T[] {
  const position = new Map<NodeId, number>()
  pathTo(tree, viewpoint).forEach((node, index) => position.set(node.nodeId, index))
  const rank = (item: T): number =>
    item.anchor === undefined ? -1 : (position.get(item.anchor) ?? -1)
  return items
    .filter((item) => item.anchor === undefined || position.has(item.anchor))
    .toSorted((a, b) => rank(a) - rank(b))
}
