/**
 * Listing conversations, and folding one into a shape a view can walk.
 *
 * Both read the log through machinery that already exists — `listConversations`
 * on the driver, and the fold from `@rrharvey/whorl-conversation`, the same
 * one a cold reader anywhere else in the system uses. The listing folds the
 * events it has already read, and the tree view calls `foldStream`. Nothing
 * here rebuilds the tree a second way.
 */

import {
  applyEvent,
  EMPTY_TREE,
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

/**
 * One conversation in a list: its counts, when it was last active, and a
 * preview of its first message.
 */
export interface ConversationListing {
  readonly conversationId: ConversationId
  /** Every stream this conversation holds — its own, and one per run it ever opened. */
  readonly streamCount: number
  readonly runCount: number
  readonly messageCount: number
  readonly deleted: boolean
  /**
   * When the conversation last changed: the timestamp of the newest event in
   * its own stream. A run's end lands there as `run.status.changed`, so a
   * conversation whose last run just finished is as fresh as that run. Absent
   * for a conversation with no events yet.
   */
  readonly lastActivity?: number
  /**
   * The first line of the first user message on the live path, cut to
   * {@link PREVIEW_LENGTH} characters, so a list can name a conversation by
   * what it was about instead of by its id. Absent when no user message on
   * the path carries text.
   */
  readonly preview?: string
}

/** How many characters of a message a listing's `preview` keeps. */
export const PREVIEW_LENGTH = 120

/** Filters, order and paging for listing conversations. */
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
    const [streams, events] = await Promise.all([
      driver.listStreams(scope),
      readStream(driver, { scope: 'conversation', ...scope }),
    ])
    // Folded from the events already in hand, so the stream is read once for
    // the tree, the activity time and the preview together.
    const tree = events.reduce(applyEvent, EMPTY_TREE)
    const lastActivity = events.at(-1)?.ts
    const preview = previewOf(tree)
    listings.push({
      conversationId,
      streamCount: streams.length,
      runCount: streams.filter((stream) => stream.scope === 'run').length,
      messageCount: tree.nodes.size,
      deleted: tree.deleted,
      ...(lastActivity === undefined ? {} : { lastActivity }),
      ...(preview === undefined ? {} : { preview }),
    })
  }
  return listings
}

/**
 * The newest event's timestamp in a conversation's own stream, or `undefined`
 * for a conversation that has none. What {@link ConversationListing.lastActivity}
 * reports, for a caller that has only the scope.
 */
export async function lastActivityOf(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<number | undefined> {
  const events = await readStream(driver, { scope: 'conversation', ...scope })
  return events.at(-1)?.ts
}

function previewOf(tree: ConversationTree): string | undefined {
  for (const node of pathTo(tree, tree.head)) {
    if (node.role !== 'user') continue
    for (const part of node.parts) {
      if (part.kind !== 'inline' || !part.mediaType.startsWith('text/')) continue
      const line = part.data.split('\n', 1)[0]?.trim() ?? ''
      if (line.length === 0) continue
      return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line
    }
  }
  return undefined
}

/** One message node as the dev tools show it, with content summarized. */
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
  /**
   * The reasoning the model wrote with this reply, stored so it can be sent
   * back to the provider that wrote it. Absent when the reply kept none.
   */
  readonly reasoning?: { readonly provider: string; readonly content: ContentSummary }
  readonly onPath: boolean
  /**
   * When the message was appended — the timestamp on its `message.appended`
   * event. Lets a view line messages up against the runs that were recorded
   * around the same time.
   */
  readonly ts?: number
}

/** A conversation's tree as the dev tools show it. */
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
    ...(node.reasoning === undefined
      ? {}
      : {
          reasoning: {
            provider: node.reasoning.provider,
            content: summarizeContent(node.reasoning.block),
          },
        }),
    onPath: onPath.has(node.nodeId),
    ...(ts === undefined ? {} : { ts }),
  }
}
