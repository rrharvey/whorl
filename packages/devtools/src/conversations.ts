/**
 * Listing conversations, and folding one into a shape a view can walk.
 *
 * Both read the log through machinery that already exists — `listConversations`
 * on the driver, and `foldStream` from `@rharvey/whorl-conversation`, the same
 * fold a cold reader anywhere else in the system uses. Nothing here rebuilds
 * the tree a second way.
 */

import {
  foldStream,
  pathTo,
  type ConversationTree,
  type MessageNode,
} from '@rharvey/whorl-conversation'
import { principalId, type ConversationId, type TenantId } from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { summarizeContent, type ContentSummary } from './shape.js'

export interface ConversationListing {
  readonly conversationId: ConversationId
  /** Every stream this conversation holds — its own, and one per run it ever opened. */
  readonly streamCount: number
  readonly runCount: number
  readonly messageCount: number
  readonly deleted: boolean
}

export interface ListConversationsOptions {
  readonly principal?: string
  readonly limit?: number
  readonly order?: 'activity' | 'id'
  readonly after?: ConversationId
}

/** Most recently active first, unless `order: 'id'` asks for a page instead. */
export async function listConversations(
  driver: StorageDriver,
  tenantId: TenantId,
  options: ListConversationsOptions = {},
): Promise<readonly ConversationListing[]> {
  const ids = await driver.listConversations({
    tenantId,
    ...(options.principal === undefined ? {} : { principal: principalId(options.principal) }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
    ...(options.order === undefined ? {} : { order: options.order }),
    ...(options.after === undefined ? {} : { after: options.after }),
  })

  const listings: ConversationListing[] = []
  for (const conversationId of ids) {
    const scope: ConversationScope = { tenantId, conversationId }
    // One conversation at a time. Listing already bounds how many of these run.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const [streams, tree] = await Promise.all([
      driver.listStreams(scope),
      foldStream(driver, { scope: 'conversation', ...scope }),
    ])
    listings.push({
      conversationId,
      streamCount: streams.length,
      runCount: streams.filter((stream) => stream.scope === 'run').length,
      messageCount: tree.nodes.size,
      deleted: tree.deleted,
    })
  }
  return listings
}

export interface ConversationNodeView {
  readonly nodeId: string
  readonly parentNodeId?: string
  readonly role: MessageNode['role']
  readonly parts: readonly ContentSummary[]
  readonly interrupted: boolean
  readonly onPath: boolean
}

export interface ConversationTreeView {
  readonly head?: string
  readonly deleted: boolean
  readonly branches: readonly { readonly fromNodeId: string; readonly reason: string }[]
  readonly nodes: readonly ConversationNodeView[]
}

/** The whole tree, every node marked with whether the live head still reaches it. */
export async function conversationTree(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<ConversationTreeView> {
  const tree = await foldStream(driver, { scope: 'conversation', ...scope })
  return toView(tree)
}

function toView(tree: ConversationTree): ConversationTreeView {
  const onPath = new Set(pathTo(tree, tree.head).map((node) => node.nodeId))
  const nodes = [...tree.nodes.values()]
    .toSorted((a, b) => (onPath.has(a.nodeId) ? 0 : 1) - (onPath.has(b.nodeId) ? 0 : 1))
    .map((node) => toNodeView(node, onPath))
  return {
    ...(tree.head === undefined ? {} : { head: tree.head }),
    deleted: tree.deleted,
    branches: tree.branches.map((branch) => ({
      fromNodeId: branch.fromNodeId,
      reason: branch.reason,
    })),
    nodes,
  }
}

function toNodeView(node: MessageNode, onPath: ReadonlySet<string>): ConversationNodeView {
  return {
    nodeId: node.nodeId,
    ...(node.parentNodeId === undefined ? {} : { parentNodeId: node.parentNodeId }),
    role: node.role,
    parts: node.parts.map(summarizeContent),
    interrupted: node.interrupted ?? false,
    onPath: onPath.has(node.nodeId),
  }
}
