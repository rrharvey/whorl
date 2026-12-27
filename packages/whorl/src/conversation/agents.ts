/**
 * Which agent a conversation belongs to, and a tenant's conversations listed
 * by agent.
 *
 * The binding is the `conversation.agent.bound` event at seq 1, so both answers
 * come from the log and need one record per conversation. The driver's own
 * listing stays the way conversations are found. This file only narrows it.
 */

import { type ConversationId } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { ConversationQuery, ConversationScope, StorageDriver, StreamId } from '../log/index.js'
import { CONVERSATION_AGENT_BOUND } from './events.js'

const AGENT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i

/**
 * Whether a host may write this name into the log as an agent's: letters,
 * digits, `.`, `_` and `-`, starting with a letter or digit, at most 64
 * characters.
 *
 * @advanced
 */
export function isAgentName(name: string): boolean {
  return AGENT_NAME.test(name)
}

/**
 * The agent a conversation is bound to, read off seq 1 of its stream.
 * Undefined for a conversation with no binding, and for one that does not
 * exist.
 *
 * @advanced
 */
export async function conversationAgent(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<string | undefined> {
  const stream: StreamId = { scope: 'conversation', ...scope }
  const [first] = await driver.read(stream, 1, 1)
  if (first === undefined) return undefined
  const decoded = decodeEvent(first.bytes)
  if (!decoded.ok || decoded.value.type !== CONVERSATION_AGENT_BOUND) return undefined
  const payload: unknown = decoded.value.payload
  if (typeof payload !== 'object' || payload === null) return undefined
  const agent = 'agent' in payload ? payload.agent : undefined
  return typeof agent === 'string' && agent.length > 0 ? agent : undefined
}

/**
 * Which conversations to list for one agent.
 *
 * @stable
 */
export interface AgentConversationQuery extends ConversationQuery {
  readonly agent: string
  /**
   * Count a conversation with no binding as this agent's. A host passes its
   * default agent here, so conversations started before bindings existed still
   * list under the agent that serves them. Leave it out to list bound
   * conversations only.
   */
  readonly unboundAs?: string
  /**
   * With `order: 'activity'`, how many of the most recently active
   * conversations to look through. Defaults to 1,000. A recency listing cannot
   * be paged (see `ConversationQuery.order`), so this caps the read. A tenant
   * with more conversations than this lists only those among its most recent.
   * With `order: 'id'` the walk pages to the end and this is ignored.
   */
  readonly scanLimit?: number
}

const DEFAULT_LIMIT = 100
const DEFAULT_SCAN_LIMIT = 1000
const PAGE = 100

/**
 * A tenant's conversations that belong to one agent, in the order the driver
 * lists them.
 *
 * It reads the driver's listing and then seq 1 of each conversation, keeping
 * those bound to `agent`, and the unbound ones too when `unboundAs` names it.
 * With `order: 'id'` a page shorter than `limit` means there are no more, the
 * same rule `StorageDriver.listConversations` follows.
 *
 * @stable
 */
export async function listAgentConversations(
  driver: StorageDriver,
  query: AgentConversationQuery,
): Promise<readonly ConversationId[]> {
  const { agent, unboundAs, scanLimit, ...listing } = query
  const limit = listing.limit ?? DEFAULT_LIMIT
  const belongs = async (conversationId: ConversationId): Promise<boolean> => {
    const bound = await conversationAgent(driver, { tenantId: query.tenantId, conversationId })
    return (bound ?? unboundAs) === agent
  }
  const keep = async (ids: readonly ConversationId[]): Promise<ConversationId[]> => {
    const flags = await Promise.all(ids.map(belongs))
    return ids.filter((_, index) => flags[index])
  }

  if ((listing.order ?? 'activity') === 'activity') {
    const ids = await driver.listConversations({
      ...listing,
      limit: scanLimit ?? DEFAULT_SCAN_LIMIT,
    })
    return (await keep(ids)).slice(0, limit)
  }

  const found: ConversationId[] = []
  let after = listing.after
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page starts after the last one
    const page = await driver.listConversations({
      ...listing,
      order: 'id',
      limit: PAGE,
      ...(after === undefined ? {} : { after }),
    })
    // oxlint-disable-next-line eslint/no-await-in-loop -- the same page, read in order
    found.push(...(await keep(page)))
    if (found.length >= limit || page.length < PAGE) break
    after = page.at(-1)
  }
  return found.slice(0, limit)
}
