/**
 * The conversation tree, as a fold over the redacted `ClientEvent` stream.
 *
 * Deliberately independent of `@rrharvey/whorl/conversation`'s own
 * `fold.ts`, which folds raw internal `WhorlEvent`s straight off the
 * storage log. This package only ever sees the redacted `ClientEvent`
 * shape that survives `packages/client`'s projection — a different input —
 * and it depends on `@rrharvey/whorl/client` + `@rrharvey/whorl/events` only,
 * not on `@rrharvey/whorl/conversation`. The three event-type strings below
 * are re-declared locally rather than imported, for that same reason.
 *
 * Same philosophy as the server-side fold: never throw on wire data, and
 * silently ignore an event that doesn't apply — an unrecognized shape, a
 * duplicate node, a parent or branch target not seen yet.
 */

import type { ClientEvent, ClientMessageNode } from '../client/index.js'
import { nodeId, type NodeId } from '../events/index.js'

const MESSAGE_APPENDED = 'message.appended'
const BRANCH_CREATED = 'branch.created'
const PATH_MOVED = 'path.moved'

const ROLES = new Set<string>(['user', 'assistant', 'system', 'tool'])

/**
 * Where a branch started, and why: an edit, regenerate, retry or fork.
 *
 * @stable
 */
export interface BranchPoint {
  readonly fromNodeId: NodeId
  readonly reason: string
}

/**
 * The conversation as the client sees it: every message node, how they connect,
 * and the current head.
 *
 * @stable
 */
export interface ConversationTree {
  readonly nodes: ReadonlyMap<NodeId, ClientMessageNode>
  /** Parent to its children, in the order they were appended. */
  readonly children: ReadonlyMap<NodeId, readonly NodeId[]>
  /** Descriptive. The forks themselves are already visible as a node with two children. */
  readonly branches: readonly BranchPoint[]
  /** Nodes with no parent, in the order they were appended. */
  readonly roots: readonly NodeId[]
  /** The current-path pointer. Undefined until the first message lands. */
  readonly head: NodeId | undefined
}

/**
 * The tree of a conversation with no messages.
 *
 * @advanced
 */
export const EMPTY_TREE: ConversationTree = {
  nodes: new Map(),
  children: new Map(),
  branches: [],
  roots: [],
  head: undefined,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Checks only the fields the tree's shape depends on; content parts pass through untouched. */
function readMessageNode(payload: unknown): ClientMessageNode | undefined {
  if (!isRecord(payload)) return undefined
  if (!isNonEmptyString(payload['nodeId'])) return undefined
  if (payload['parentNodeId'] !== undefined && !isNonEmptyString(payload['parentNodeId'])) {
    return undefined
  }
  if (typeof payload['role'] !== 'string' || !ROLES.has(payload['role'])) return undefined
  if (!Array.isArray(payload['parts'])) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- shape-checked above; other fields pass through as-is
  return payload as unknown as ClientMessageNode
}

function applyMessageAppended(tree: ConversationTree, payload: unknown): ConversationTree {
  const node = readMessageNode(payload)
  if (node === undefined) return tree
  // A duplicate delivery (or a replayed reconnect) must not append the node twice.
  if (tree.nodes.has(node.nodeId)) return tree
  const parent = node.parentNodeId
  if (parent !== undefined && !tree.nodes.has(parent)) return tree

  const children = new Map(tree.children)
  if (parent !== undefined) {
    children.set(parent, [...(children.get(parent) ?? []), node.nodeId])
  }
  return {
    nodes: new Map(tree.nodes).set(node.nodeId, node),
    children,
    branches: tree.branches,
    roots: parent === undefined ? [...tree.roots, node.nodeId] : tree.roots,
    head: node.nodeId,
  }
}

function applyBranchCreated(tree: ConversationTree, payload: unknown): ConversationTree {
  if (!isRecord(payload)) return tree
  const from = payload['fromNodeId']
  const reason = payload['reason']
  if (!isNonEmptyString(from) || !isNonEmptyString(reason)) return tree
  const fromNode = nodeId(from)
  if (!tree.nodes.has(fromNode)) return tree
  return { ...tree, branches: [...tree.branches, { fromNodeId: fromNode, reason }] }
}

function applyPathMoved(tree: ConversationTree, payload: unknown): ConversationTree {
  if (!isRecord(payload)) return tree
  const to = payload['toNodeId']
  if (!isNonEmptyString(to)) return tree
  const toNode = nodeId(to)
  if (!tree.nodes.has(toNode)) return tree
  return { ...tree, head: toNode }
}

/**
 * Folds one `ClientEvent` into the tree, returning the tree it produces.
 *
 * Returns the tree unchanged when the event doesn't apply: an unrecognized
 * type, a duplicate node, a parent or branch target not seen yet.
 */
export function applyClientEvent(tree: ConversationTree, event: ClientEvent): ConversationTree {
  switch (event.type) {
    case MESSAGE_APPENDED:
      return applyMessageAppended(tree, event.payload)
    case BRANCH_CREATED:
      return applyBranchCreated(tree, event.payload)
    case PATH_MOVED:
      return applyPathMoved(tree, event.payload)
    default:
      return tree
  }
}

/**
 * The messages from a root down to `node`, oldest first. Empty when the
 * node isn't in the tree.
 *
 * @stable
 */
export function pathTo(
  tree: ConversationTree,
  node: NodeId | undefined,
): readonly ClientMessageNode[] {
  const path: ClientMessageNode[] = []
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
 * The path down to the head — the primary view most consumers want. Empty until the first message lands.
 *
 * @stable
 */
export function currentPath(tree: ConversationTree): readonly ClientMessageNode[] {
  return pathTo(tree, tree.head)
}
