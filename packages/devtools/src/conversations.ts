/**
 * Listing conversations, and folding one into a shape a view can walk.
 *
 * Both read the log through machinery that already exists — `listConversations`
 * on the driver, and the fold from `@rharvey/whorl/conversation`, the same
 * one a cold reader anywhere else in the system uses. The listing folds the
 * events it has already read, and the tree view calls `foldStream`. Nothing
 * here rebuilds the tree a second way.
 */

import {
  MESSAGE_APPENDED,
  pathTo,
  type ConversationTree,
  type MessageNode,
} from '@rharvey/whorl/conversation'
import { applyEvent, EMPTY_TREE, foldStream } from '@rharvey/whorl/conversation/advanced'
import { principalId, type ConversationId, type TenantId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import { readStream } from '@rharvey/whorl/run'
import { latestRunAgent, type RecordedAgent } from './agents.js'
import { summarizeContent, type ContentSummary } from './shape.js'

/**
 * One conversation in a list: its counts, when it was last active, and a
 * preview of its first message.
 *
 * @stable
 */
export interface ConversationListing {
  readonly conversationId: ConversationId
  /** Every stream this conversation holds — its own, and one per run it ever opened. */
  readonly streamCount: number
  readonly runCount: number
  readonly messageCount: number
  readonly deleted: boolean
  /** Archived conversations are left out of a search unless it asks for them. */
  readonly archived: boolean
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
  /**
   * The agent the conversation belongs to: the one it is bound to, or for a
   * conversation with no binding the one its latest run names. Absent when
   * neither names one.
   */
  readonly agent?: string
}

/** Says which agent a conversation with messages belongs to, given what the log records. */
export type AgentResolver = (recorded: RecordedAgent) => string | undefined

const asRecorded: AgentResolver = (recorded) => recorded.bound ?? recorded.lastRun

/**
 * How many characters of a message a listing's `preview` keeps.
 *
 * @internal
 */
export const PREVIEW_LENGTH = 120

/**
 * Filters, order and paging for listing conversations.
 *
 * @stable
 */
export interface ListConversationsOptions {
  readonly principal?: string
  readonly limit?: number
  readonly order?: 'activity' | 'id'
  readonly after?: ConversationId
}

/**
 * Most recently active first, unless `order: 'id'` asks for a page instead.
 * One page of the driver's own listing, so it stops at the driver's limit (100
 * by default). {@link searchConversations} reads the whole tenant and filters it.
 *
 * @stable
 */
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
    // One conversation at a time. Listing already bounds how many of these run.
    // oxlint-disable-next-line eslint/no-await-in-loop
    listings.push(await listingOf(driver, { tenantId, conversationId }))
  }
  return listings
}

/**
 * How many rows {@link searchConversations} returns when no `limit` is given.
 *
 * @internal
 */
export const DEFAULT_SEARCH_LIMIT = 100

/**
 * Which conversations a search keeps by whether they are archived: `exclude`
 * leaves archived ones out, `include` keeps every one, and `only` keeps only
 * archived ones.
 *
 * @advanced
 */
export type ArchivedFilter = 'exclude' | 'include' | 'only'

/**
 * Which conversations a search keeps by whether they are marked deleted, with
 * the same three choices as {@link ArchivedFilter}.
 *
 * @internal
 */
export type DeletedFilter = 'exclude' | 'include' | 'only'

/**
 * Filters and a row limit for {@link searchConversations}.
 *
 * @internal
 */
export interface SearchConversationsOptions {
  /** Defaults to `exclude`, so an archived conversation stays out of sight until asked for. */
  readonly archived?: ArchivedFilter
  /**
   * Defaults to `exclude`. A deleted conversation is frozen and on its way to
   * being erased, so a listing leaves it out unless asked.
   */
  readonly deleted?: DeletedFilter
  /** Only conversations this principal opened a stream on. */
  readonly principal?: string
  /**
   * Text to look for, ignoring case. A conversation matches when its id, or
   * the text of any user or assistant message on its live path, contains it.
   * Blank text matches every conversation.
   */
  readonly search?: string
  /**
   * Only conversations last active at or after this time, in milliseconds
   * since the epoch. A conversation with no events yet has no activity time,
   * so it never matches.
   */
  readonly since?: number
  /** Only conversations that belong to this agent. */
  readonly agent?: string
  /**
   * Decides which agent each conversation belongs to. A server that runs
   * agents passes its own rule, because it answers some conversations with its
   * default agent. Left out, a row names the agent the log records.
   */
  readonly agentOf?: AgentResolver
  /** At most this many rows, newest first. Defaults to {@link DEFAULT_SEARCH_LIMIT}. */
  readonly limit?: number
}

/**
 * The rows a search kept, and how many matched before the limit cut them.
 *
 * @advanced
 */
export interface ConversationSearchResult {
  /** Most recently active first, then by id. At most `limit` of them. */
  readonly conversations: readonly ConversationListing[]
  /** How many conversations matched the filters, counting those past `limit`. */
  readonly matched: number
  /**
   * Every agent any conversation of the tenant belongs to, in name order. The
   * filters do not narrow it, so a list filtered to one agent still offers the
   * others.
   */
  readonly agents: readonly string[]
}

/** How many ids one driver page asks for while walking the whole tenant. */
const SCAN_PAGE = 100

/**
 * Every conversation in the tenant that matches the filters, most recently
 * active first.
 *
 * It walks the whole tenant in id order, folds each conversation, filters,
 * then sorts by activity. A filter can only be honest about conversations it
 * has read, so nothing here stops at the driver's page size. Raising `limit`
 * is how a screen shows more rows. Asking again from an offset in an activity
 * order could skip a row that moved while the reader looked.
 *
 * The walk reads every conversation's own stream on each call, which is fine
 * for hundreds of conversations. `limit` must be a whole number of 1 or more.
 *
 * @internal
 */
export async function searchConversations(
  driver: StorageDriver,
  tenantId: TenantId,
  options: SearchConversationsOptions = {},
): Promise<ConversationSearchResult> {
  const limit = options.limit ?? DEFAULT_SEARCH_LIMIT
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a whole number of 1 or more, got ${limit}`)
  }
  const needle = options.search?.trim().toLowerCase() ?? ''
  const archived = options.archived ?? 'exclude'
  const deleted = options.deleted ?? 'exclude'
  const principal =
    options.principal === undefined ? {} : { principal: principalId(options.principal) }

  const matches: ConversationListing[] = []
  const agents = new Set<string>()
  let after: ConversationId | undefined
  for (;;) {
    // Each page names where the last one ended, so the pages run in order.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const page = await driver.listConversations({
      tenantId,
      ...principal,
      order: 'id',
      limit: SCAN_PAGE,
      ...(after === undefined ? {} : { after }),
    })
    for (const conversationId of page) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { listing, text } = await readConversation(
        driver,
        { tenantId, conversationId },
        options.agentOf,
      )
      if (listing.agent !== undefined) agents.add(listing.agent)
      if (options.agent !== undefined && listing.agent !== options.agent) continue
      if (options.since !== undefined && (listing.lastActivity ?? -Infinity) < options.since) {
        continue
      }
      if (!keepMarked(archived, listing.archived)) continue
      if (!keepMarked(deleted, listing.deleted)) continue
      if (needle.length > 0 && !text.toLowerCase().includes(needle)) continue
      matches.push(listing)
    }
    after = page.at(-1)
    if (page.length < SCAN_PAGE || after === undefined) break
  }

  matches.sort(
    (a, b) =>
      (b.lastActivity ?? -Infinity) - (a.lastActivity ?? -Infinity) ||
      (a.conversationId < b.conversationId ? -1 : a.conversationId > b.conversationId ? 1 : 0),
  )
  return {
    conversations: matches.slice(0, limit),
    matched: matches.length,
    agents: [...agents].toSorted(),
  }
}

function keepMarked(filter: ArchivedFilter | DeletedFilter, marked: boolean): boolean {
  if (filter === 'include') return true
  return filter === 'only' ? marked : !marked
}

/**
 * Reads an `archived` or `deleted` filter a person typed. Throws a `TypeError`
 * unless it is `exclude`, `include` or `only`.
 */
export function parseMarkFilter(value: string, name: string): ArchivedFilter {
  if (value === 'exclude' || value === 'include' || value === 'only') return value
  throw new TypeError(`${name} must be exclude, include or only, got "${value}"`)
}

async function listingOf(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<ConversationListing> {
  return (await readConversation(driver, scope)).listing
}

/**
 * One conversation's listing, and the text a search looks through: its id and
 * every user and assistant message on the live path, one per line.
 */
async function readConversation(
  driver: StorageDriver,
  scope: ConversationScope,
  resolve: AgentResolver = asRecorded,
): Promise<{ readonly listing: ConversationListing; readonly text: string }> {
  const [streams, events] = await Promise.all([
    driver.listStreams(scope),
    readStream(driver, { scope: 'conversation', ...scope }),
  ])
  // Folded from the events already in hand, so the stream is read once for
  // the tree, the activity time and the preview together.
  const tree = events.reduce(applyEvent, EMPTY_TREE)
  const lastActivity = events.at(-1)?.ts
  const preview = previewOf(tree)
  const agent = await treeAgent(driver, scope, tree, resolve)
  const listing: ConversationListing = {
    conversationId: scope.conversationId,
    streamCount: streams.length,
    runCount: streams.filter((stream) => stream.scope === 'run').length,
    messageCount: tree.nodes.size,
    deleted: tree.deleted,
    archived: tree.archived,
    ...(lastActivity === undefined ? {} : { lastActivity }),
    ...(preview === undefined ? {} : { preview }),
    ...(agent === undefined ? {} : { agent }),
  }
  return { listing, text: [scope.conversationId, ...messageTexts(tree)].join('\n') }
}

/** The agent a folded conversation belongs to. One where nothing was said belongs to none yet. */
async function treeAgent(
  driver: StorageDriver,
  scope: ConversationScope,
  tree: ConversationTree,
  resolve: AgentResolver,
): Promise<string | undefined> {
  if (tree.agent !== undefined) return resolve({ bound: tree.agent })
  if (tree.nodes.size === 0) return undefined
  const lastRun = await latestRunAgent(driver, scope)
  return resolve(lastRun === undefined ? {} : { lastRun })
}

/** The text parts of every user and assistant message on the live path. */
function messageTexts(tree: ConversationTree): string[] {
  const texts: string[] = []
  for (const node of pathTo(tree, tree.head)) {
    if (node.role !== 'user' && node.role !== 'assistant') continue
    for (const part of node.parts) {
      if (part.kind === 'inline' && part.mediaType.startsWith('text/')) texts.push(part.data)
    }
  }
  return texts
}

/**
 * The newest event's timestamp in a conversation's own stream, or `undefined`
 * for a conversation that has none. What {@link ConversationListing.lastActivity}
 * reports, for a caller that has only the scope.
 *
 * @internal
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

/**
 * One message node as the dev tools show it, with content summarized.
 *
 * @advanced
 */
export interface ConversationNodeView {
  readonly nodeId: string
  readonly parentNodeId?: string
  readonly role: MessageNode['role']
  readonly parts: readonly ContentSummary[]
  /**
   * The calls an assistant message asked for. A reply that only calls a tool has
   * no `parts`, so these are all a view has to show for it.
   */
  /** The skill the person called with a `user` message. Its text is the skill's arguments. */
  readonly skill?: { readonly name: string; readonly version: string }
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

/**
 * A conversation's tree as the dev tools show it.
 *
 * @advanced
 */
export interface ConversationTreeView {
  readonly head?: string
  /**
   * The agent the conversation belongs to, by the same rule as a listing.
   * Absent before the first message, and when nothing names one.
   */
  readonly agent?: string
  readonly deleted: boolean
  readonly archived: boolean
  readonly branches: readonly { readonly fromNodeId: string; readonly reason: string }[]
  readonly nodes: readonly ConversationNodeView[]
}

/**
 * The whole tree, every node marked with whether the live head still reaches
 * it, and stamped with when its `message.appended` event was written. The fold
 * builds the tree; the raw stream is only read for those timestamps, which the
 * folded nodes do not keep.
 *
 * @internal
 */
export async function conversationTree(
  driver: StorageDriver,
  scope: ConversationScope,
  resolve: AgentResolver = asRecorded,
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
  const agent = await treeAgent(driver, scope, tree, resolve)
  return { ...toView(tree, appendedAt), ...(agent === undefined ? {} : { agent }) }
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
    archived: tree.archived,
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
    ...(node.skill === undefined
      ? {}
      : { skill: { name: node.skill.name, version: node.skill.version } }),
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

/**
 * Reads a time a person typed: an ISO 8601 date or date-time, or milliseconds
 * since the epoch. Throws a `TypeError` for anything else, so a server answers
 * 400 and the CLI exits 2.
 */
export function parseTime(value: string, name: string): number {
  const trimmed = value.trim()
  const ms = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed)
  if (trimmed.length === 0 || !Number.isFinite(ms)) {
    throw new TypeError(
      `${name} must be an ISO date or milliseconds since the epoch, got "${value}"`,
    )
  }
  return ms
}

/**
 * Reads a row limit a person typed. Throws a `TypeError` unless it is a whole
 * number of 1 or more.
 */
export function parseLimit(value: string, name: string): number {
  const limit = /^\d+$/.test(value.trim()) ? Number(value) : Number.NaN
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError(`${name} must be a whole number of 1 or more, got "${value}"`)
  }
  return limit
}
