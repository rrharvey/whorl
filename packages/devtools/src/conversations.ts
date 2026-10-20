/**
 * Listing conversations, and folding one into a shape a view can walk.
 *
 * Both read the log through machinery that already exists — `listConversations`
 * on the driver, and `foldStream` from `@rrharvey/whorl-conversation`, the same
 * fold a cold reader anywhere else in the system uses. Nothing here rebuilds
 * the tree a second way.
 */

import {
  foldStream,
  MESSAGE_APPENDED,
  pathTo,
  type ConversationTree,
  type MessageNode,
} from '@rrharvey/whorl-conversation'
import { principalId, type ConversationId, type TenantId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { readStream } from '@rrharvey/whorl-run'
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
  /**
   * The calls an assistant message asked for. A reply that only calls a tool has
   * no `parts`, so these are all a view has to show for it.
   */
  readonly toolCalls?: readonly {
    readonly toolCallId: string
    readonly name: string
    readonly arguments: ContentSummary
  }[]
  /** Which call a `tool` message answers. */
  readonly toolCallId?: string
  readonly interrupted: boolean
  readonly onPath: boolean
  /**
   * When the message was appended — the timestamp on its `message.appended`
   * event. Lets a view line messages up against the runs that were recorded
   * around the same time.
   */
  readonly ts?: number
}

export interface ConversationTreeView {
  readonly head?: string
  readonly deleted: boolean
  readonly branches: readonly { readonly fromNodeId: string; readonly reason: string }[]
  readonly nodes: readonly ConversationNodeView[]
}

/**
 * The whole tree, every node marked with whether the live head still reaches
 * it, and stamped with when its `message.appended` event was written. The fold
 * builds the tree; the raw stream is only read for those timestamps, which the
 * folded nodes do not keep.
 */
export async function conversationTree(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<ConversationTreeView> {
  const [tree, events] = await Promise.all([
    foldStream(driver, { scope: 'conversation', ...scope }),
    readStream(driver, { scope: 'conversation', ...scope }),
  ])
  const appendedAt = new Map<string, number>()
  for (const event of events) {
    if (event.type === MESSAGE_APPENDED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is the node it appended
      appendedAt.set((event.payload as MessageNode).nodeId, event.ts)
    }
  }
  return toView(tree, appendedAt)
}

function toView(
  tree: ConversationTree,
  appendedAt: ReadonlyMap<string, number>,
): ConversationTreeView {
  const onPath = new Set(pathTo(tree, tree.head).map((node) => node.nodeId))
  const nodes = [...tree.nodes.values()]
    .toSorted((a, b) => (onPath.has(a.nodeId) ? 0 : 1) - (onPath.has(b.nodeId) ? 0 : 1))
    .map((node) => toNodeView(node, onPath, appendedAt.get(node.nodeId)))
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

function toNodeView(
  node: MessageNode,
  onPath: ReadonlySet<string>,
  ts: number | undefined,
): ConversationNodeView {
  return {
    nodeId: node.nodeId,
    ...(node.parentNodeId === undefined ? {} : { parentNodeId: node.parentNodeId }),
    role: node.role,
    parts: node.parts.map(summarizeContent),
    ...(node.toolCalls === undefined
      ? {}
      : {
          toolCalls: node.toolCalls.map((call) => ({
            toolCallId: call.toolCallId,
            name: call.name,
            arguments: summarizeContent(call.arguments),
          })),
        }),
    ...(node.toolCallId === undefined ? {} : { toolCallId: node.toolCallId }),
    interrupted: node.interrupted ?? false,
    onPath: onPath.has(node.nodeId),
    ...(ts === undefined ? {} : { ts }),
  }
}
