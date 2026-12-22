/**
 * A tenant's conversations as a history list shows them: most recent first, a
 * page at a time, each with a line of what it was about.
 *
 * The driver says which conversations exist and in what order. Everything a
 * row says comes from folding that conversation's own stream, so nothing here
 * is a second record to keep in step.
 */

import type { ConversationId, DurableEvent, PrincipalId, TenantId } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { ConversationScope, StorageDriver, StreamId } from '../log/index.js'
import { applyEvent, currentPath, EMPTY_TREE, type ConversationTree } from './fold.js'

/**
 * One conversation in a history list.
 *
 * @stable
 */
export interface ConversationSummary {
  readonly conversationId: ConversationId
  /**
   * The start of the first user message on the current path, on one line and
   * at most 120 characters. Absent when that message has no text, such as a
   * photo sent alone. It holds only content tagged `user-content`.
   */
  readonly preview?: string
  /** When the conversation's first event was written, in milliseconds since the epoch. */
  readonly startedAt: number
  /** When its newest event was written. A run's end counts, a run's steps do not. */
  readonly lastActivity: number
  readonly archived: boolean
  /** The agent the conversation is bound to. Absent for one with no binding. */
  readonly agent?: string
  /** The principal on the conversation's first event: who started it. */
  readonly startedBy: PrincipalId
}

/**
 * Which conversations to summarize, and which page of them.
 *
 * @stable
 */
export interface ConversationSummaryQuery {
  readonly tenantId: TenantId
  /**
   * List only conversations this principal started a run in, by sending a
   * message. Omit it to list every conversation in the tenant, which is every
   * user's when users share one.
   */
  readonly principal?: PrincipalId
  /**
   * `exclude`, the default, leaves archived conversations out. `include` keeps
   * them, and `only` lists nothing else.
   */
  readonly archived?: 'exclude' | 'include' | 'only'
  /** The most rows a page holds. Defaults to 20. */
  readonly limit?: number
  /** The `next` of the page before. Omit it for the first page. */
  readonly before?: number
  /**
   * Leaves out each conversation it answers `false` for. A host that checks
   * who may read a conversation runs that check here.
   */
  readonly keep?: (summary: ConversationSummary) => boolean | Promise<boolean>
}

/**
 * One page of a history list.
 *
 * @stable
 */
export interface ConversationSummaryPage {
  readonly conversations: readonly ConversationSummary[]
  /**
   * Pass it as `before` to get the next page. Absent on the last page. A page
   * can hold fewer rows than `limit`, or none, and still have a `next`,
   * because one call looks through a bounded number of conversations.
   */
  readonly next?: number
}

const DEFAULT_LIMIT = 20
const PREVIEW_LENGTH = 120

/**
 * How many conversations one call reads before it answers with what it has. A
 * caller allowed to see two conversations of a tenant's ten thousand would
 * otherwise have the whole tenant read for one page.
 */
const SCAN_LIMIT = 200

/**
 * A page of a tenant's conversations, most recently active first, each with a
 * preview and its dates. It leaves out a conversation marked deleted, and one
 * where nothing has been said yet.
 *
 * A conversation that takes a message while someone pages moves to the front,
 * so a later page may not hold it. Listing again from the top does.
 *
 * It reads each listed conversation's own stream, so a page costs as much as
 * opening every conversation on it. Throws a `TypeError` when the storage
 * driver has no `listRecentConversations`.
 *
 * @stable
 */
export async function listConversationSummaries(
  driver: StorageDriver,
  query: ConversationSummaryQuery,
): Promise<ConversationSummaryPage> {
  if (driver.listRecentConversations === undefined) {
    throw new TypeError('this storage driver has no listRecentConversations')
  }
  const limit = query.limit ?? DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`)
  }
  const archived = query.archived ?? 'exclude'
  const wanted = async (summary: ConversationSummary): Promise<boolean> => {
    if (archived !== 'include' && summary.archived !== (archived === 'only')) return false
    return query.keep === undefined || (await query.keep(summary))
  }

  const found: ConversationSummary[] = []
  let before = query.before
  let scanned = 0
  while (scanned < SCAN_LIMIT) {
    const size = Math.min(limit, SCAN_LIMIT - scanned)
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page starts after the last one
    const page = await driver.listRecentConversations({
      tenantId: query.tenantId,
      ...(query.principal === undefined ? {} : { principal: query.principal }),
      limit: size,
      ...(before === undefined ? {} : { before }),
    })
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same page, read at once
    const rows = await Promise.all(
      page.map(async ({ conversationId, activity }) => {
        const summary = await summarize(driver, { tenantId: query.tenantId, conversationId })
        const keep = summary !== undefined && (await wanted(summary))
        return { activity, summary: keep ? summary : undefined }
      }),
    )
    for (const { activity, summary } of rows) {
      before = activity
      if (summary !== undefined) found.push(summary)
      // Rows past this one were read and not listed, so the next page starts
      // here and reads them again.
      if (found.length === limit) return { conversations: found, next: activity }
    }
    if (page.length < size) return { conversations: found }
    scanned += page.length
  }
  return { conversations: found, ...(before === undefined ? {} : { next: before }) }
}

/** One conversation's row, or `undefined` for one that is deleted or has no message. */
async function summarize(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<ConversationSummary | undefined> {
  const { tree, first, last } = await readTree(driver, { scope: 'conversation', ...scope })
  if (first === undefined || last === undefined || tree.deleted || tree.nodes.size === 0) {
    return undefined
  }
  const preview = previewOf(tree)
  return {
    conversationId: scope.conversationId,
    ...(preview === undefined ? {} : { preview }),
    startedAt: first.ts,
    lastActivity: last.ts,
    archived: tree.archived,
    ...(tree.agent === undefined ? {} : { agent: tree.agent }),
    startedBy: first.principal,
  }
}

async function readTree(
  driver: StorageDriver,
  stream: StreamId,
): Promise<{ tree: ConversationTree; first?: DurableEvent; last?: DurableEvent }> {
  const batchSize = 256
  let tree = EMPTY_TREE
  let first: DurableEvent | undefined
  let last: DurableEvent | undefined
  let fromSeq = 1
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each read starts where the last one ended
    const batch = await driver.read(stream, fromSeq, batchSize)
    for (const record of batch) {
      const decoded = decodeEvent(record.bytes)
      if (!decoded.ok || decoded.value.durability !== 'durable') continue
      first ??= decoded.value
      last = decoded.value
      tree = applyEvent(tree, decoded.value)
    }
    if (batch.length < batchSize) break
    fromSeq = (batch.at(-1)?.seq ?? fromSeq) + 1
  }
  return {
    tree,
    ...(first === undefined ? {} : { first }),
    ...(last === undefined ? {} : { last }),
  }
}

/**
 * Takes text only from parts tagged `user-content`. A host may write a user
 * message that carries content the person never typed, tagged as such, and a
 * list goes to a browser.
 */
function previewOf(tree: ConversationTree): string | undefined {
  const message = currentPath(tree).find((node) => node.role === 'user')
  for (const part of message?.parts ?? []) {
    if (!part.mediaType.startsWith('text/') || !part.tags.includes('user-content')) continue
    const text = part.kind === 'inline' ? part.data : part.kind === 'ref' ? part.preview : undefined
    // Cut by whole characters, so an emoji at the end is never split in half.
    const line = Array.from(
      (text ?? '')
        .slice(0, PREVIEW_LENGTH * 4)
        .replaceAll(/\s+/g, ' ')
        .trim(),
    )
    if (line.length === 0) continue
    return line.length > PREVIEW_LENGTH
      ? `${line.slice(0, PREVIEW_LENGTH - 1).join('')}…`
      : line.join('')
  }
  return undefined
}

/**
 * Who started a conversation, off its first event. `undefined` for a
 * conversation with no events yet. `startedBy` is absent when this build
 * cannot read the first event.
 *
 * @internal
 */
export async function conversationStart(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<{ readonly startedBy?: PrincipalId } | undefined> {
  const [first] = await driver.read({ scope: 'conversation', ...scope }, 1, 1)
  if (first === undefined) return undefined
  const decoded = decodeEvent(first.bytes)
  return decoded.ok ? { startedBy: decoded.value.principal } : {}
}
