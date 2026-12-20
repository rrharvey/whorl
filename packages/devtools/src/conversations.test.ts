import { openConversation } from '@rrharvey/whorl/conversation'
import { conversationId } from '@rrharvey/whorl/events'
import { inlineText } from '@rrharvey/whorl/run'
import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  conversationTree,
  listConversations,
  parseLimit,
  parseTime,
  PREVIEW_LENGTH,
  searchConversations,
} from './conversations.js'
import {
  clockTools,
  context,
  PRINCIPAL,
  recordTurn,
  scriptedModel,
  SCOPE,
  SECRET_HASH_KEY,
  TENANT,
} from './fixtures.test-support.js'

/** A user message with no run after it, in a conversation of its own. */
async function appendUserMessage(driver: SqliteDriver, id: string, text: string): Promise<void> {
  const conversation = await openConversation(
    driver,
    { tenantId: TENANT, conversationId: conversationId(id) },
    { secretHashKey: SECRET_HASH_KEY, principal: PRINCIPAL },
  )
  const landed = await conversation.appendMessage({
    ...context(),
    expectedHeadNodeId: conversation.head,
    role: 'user',
    parts: [inlineText(text)],
  })
  if (!landed.ok) throw new Error(`message did not land: ${landed.reason}`)
}

describe('listConversations / conversationTree', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('lists the conversation a turn wrote into, with its stream and run counts', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const listed = await listConversations(driver, TENANT)
    expect(listed).toHaveLength(1)
    expect(listed[0]?.conversationId).toBe(SCOPE.conversationId)
    expect(listed[0]?.runCount).toBe(1)
    expect(listed[0]?.messageCount).toBe(2) // the user's message, the assistant's reply
    expect(listed[0]?.deleted).toBe(false)
  })

  it('names a conversation by its first user message and says when it last changed', async () => {
    const before = Date.now()
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const [listed] = await listConversations(driver, TENANT)
    expect(listed?.preview).toBe('hello')
    expect(listed?.lastActivity).toBeGreaterThanOrEqual(before)
    expect(listed?.lastActivity).toBeLessThanOrEqual(Date.now())
  })

  it('the preview is the first line of the message, cut to the preview length', async () => {
    const long = `${'x'.repeat(PREVIEW_LENGTH + 20)}\nsecond line`
    await appendUserMessage(driver, 'conv_long', long)
    await appendUserMessage(driver, 'conv_lines', '  first line  \nsecond line')

    const listed = await listConversations(driver, TENANT, { order: 'id' })
    const byId = new Map(listed.map((entry) => [entry.conversationId, entry]))
    expect(byId.get(conversationId('conv_lines'))?.preview).toBe('first line')
    const cut = byId.get(conversationId('conv_long'))?.preview
    expect(cut).toHaveLength(PREVIEW_LENGTH)
    expect(cut?.endsWith('…')).toBe(true)
  })

  it('a conversation opened but never written to has no preview and no activity', async () => {
    await openConversation(
      driver,
      { tenantId: TENANT, conversationId: conversationId('conv_empty') },
      { secretHashKey: SECRET_HASH_KEY, principal: PRINCIPAL },
    )

    const [listed] = await listConversations(driver, TENANT)
    expect(listed?.conversationId).toBe(conversationId('conv_empty'))
    expect(listed?.preview).toBeUndefined()
    expect(listed?.lastActivity).toBeUndefined()
  })

  it('narrowing by principal only matches a conversation that principal opened a stream on', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const matched = await listConversations(driver, TENANT, { principal: PRINCIPAL })
    expect(matched).toHaveLength(1)

    const unmatched = await listConversations(driver, TENANT, { principal: 'usr_someone_else' })
    expect(unmatched).toHaveLength(0)
  })

  it('the tree marks every node on the live path, and the user + assistant nodes are on it', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const tree = await conversationTree(driver, SCOPE)
    expect(tree.nodes).toHaveLength(2)
    expect(tree.nodes.every((node) => node.onPath)).toBe(true)
    expect(tree.nodes.every((node) => typeof node.ts === 'number')).toBe(true)
    expect(tree.nodes.map((node) => node.role)).toEqual(['user', 'assistant'])
    expect(tree.nodes[0]?.parts[0]).toMatchObject({ kind: 'inline', text: 'hello' })
    expect(tree.deleted).toBe(false)
    expect(tree.head).toBeDefined()
  })

  it('a reply that calls a tool carries the call, and the tool message names the call it answers', async () => {
    await recordTurn(
      driver,
      scriptedModel([
        { text: '', toolCalls: [{ id: 'toolu_1', name: 'clock', args: { tz: 'utc' } }] },
      ]),
      'what time is it',
      { tools: clockTools().registry },
    )

    const tree = await conversationTree(driver, SCOPE)
    expect(tree.nodes.map((node) => node.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(tree.nodes[1]?.toolCalls).toEqual([
      {
        toolCallId: 'toolu_1',
        name: 'clock',
        arguments: expect.objectContaining({ kind: 'inline', text: '{"tz":"utc"}' }),
      },
    ])
    expect(tree.nodes[2]?.toolCallId).toBe('toolu_1')
    expect(tree.nodes[0]?.toolCalls).toBeUndefined()
  })
})

describe('searchConversations', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await driver.close()
  })

  /** Writes one conversation per entry, each a minute after the last. */
  async function seedAt(entries: readonly (readonly [string, string, number])[]): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (const [id, text, at] of entries) {
      vi.setSystemTime(at)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await appendUserMessage(driver, id, text)
    }
    vi.useRealTimers()
  }

  it('lists every conversation, most recently active first, and counts them', async () => {
    await seedAt([
      ['conv_a', 'oldest', 1_000],
      ['conv_c', 'newest', 3_000],
      ['conv_b', 'middle', 2_000],
    ])

    const found = await searchConversations(driver, TENANT)
    expect(found.matched).toBe(3)
    expect(found.conversations.map((c) => c.conversationId)).toEqual(['conv_c', 'conv_b', 'conv_a'])
  })

  it('looks past the first page of the driver, and limit cuts only the rows', async () => {
    const entries = Array.from(
      { length: 130 },
      (_, i) => [`conv_${String(i).padStart(3, '0')}`, `message ${i}`, 1_000 + i] as const,
    )
    await seedAt(entries)

    const all = await searchConversations(driver, TENANT, { limit: 200 })
    expect(all.matched).toBe(130)
    expect(all.conversations).toHaveLength(130)
    expect(all.conversations[0]?.conversationId).toBe('conv_129')

    const first = await searchConversations(driver, TENANT, { limit: 50 })
    expect(first.matched).toBe(130)
    expect(first.conversations).toHaveLength(50)

    // The default cuts at 100 and still says how many there were.
    const cut = await searchConversations(driver, TENANT)
    expect(cut.conversations).toHaveLength(100)
    expect(cut.matched).toBe(130)
  })

  it('search matches any user or assistant message on the live path, ignoring case', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'The Forecast says rain' }]), 'hello')
    await appendUserMessage(driver, 'conv_other', 'first line\nsecond line mentions forecast')
    await appendUserMessage(driver, 'conv_unrelated', 'nothing to see')

    const byReply = await searchConversations(driver, TENANT, { search: 'FORECAST' })
    expect(byReply.conversations.map((c) => c.conversationId).toSorted()).toEqual([
      SCOPE.conversationId,
      'conv_other',
    ])
    expect(byReply.matched).toBe(2)

    const byId = await searchConversations(driver, TENANT, { search: 'unrelat' })
    expect(byId.conversations.map((c) => c.conversationId)).toEqual(['conv_unrelated'])

    const blank = await searchConversations(driver, TENANT, { search: '   ' })
    expect(blank.matched).toBe(3)
  })

  it('since keeps conversations active at or after the time, and drops ones with no events', async () => {
    await seedAt([
      ['conv_old', 'old', 1_000],
      ['conv_new', 'new', 5_000],
    ])
    await openConversation(
      driver,
      { tenantId: TENANT, conversationId: conversationId('conv_empty') },
      { secretHashKey: SECRET_HASH_KEY, principal: PRINCIPAL },
    )

    const recent = await searchConversations(driver, TENANT, { since: 5_000 })
    expect(recent.conversations.map((c) => c.conversationId)).toEqual(['conv_new'])
    expect((await searchConversations(driver, TENANT)).matched).toBe(3)
  })

  it('narrows by principal', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    expect((await searchConversations(driver, TENANT, { principal: PRINCIPAL })).matched).toBe(1)
    expect((await searchConversations(driver, TENANT, { principal: 'usr_other' })).matched).toBe(0)
  })

  it('leaves archived conversations out unless asked', async () => {
    await appendUserMessage(driver, 'conv_kept', 'kept')
    await appendUserMessage(driver, 'conv_put_away', 'put away')
    const writer = await openConversation(
      driver,
      { tenantId: TENANT, conversationId: conversationId('conv_put_away') },
      { secretHashKey: SECRET_HASH_KEY, principal: PRINCIPAL },
    )
    await writer.archive(context())
    await writer.close()

    const ids = async (archived?: 'exclude' | 'include' | 'only') =>
      (
        await searchConversations(driver, TENANT, archived === undefined ? {} : { archived })
      ).conversations
        .map((c) => c.conversationId)
        .toSorted()
    expect(await ids()).toEqual(['conv_kept'])
    expect(await ids('exclude')).toEqual(['conv_kept'])
    expect(await ids('only')).toEqual(['conv_put_away'])
    expect(await ids('include')).toEqual(['conv_kept', 'conv_put_away'])
  })

  it('leaves deleted conversations out unless asked', async () => {
    await appendUserMessage(driver, 'conv_kept', 'kept')
    await appendUserMessage(driver, 'conv_gone', 'gone')
    const writer = await openConversation(
      driver,
      { tenantId: TENANT, conversationId: conversationId('conv_gone') },
      { secretHashKey: SECRET_HASH_KEY, principal: PRINCIPAL },
    )
    await writer.markDeleted({ ...context(), reason: 'user-request' })
    await writer.close()

    const ids = async (deleted?: 'exclude' | 'include' | 'only') =>
      (
        await searchConversations(driver, TENANT, deleted === undefined ? {} : { deleted })
      ).conversations
        .map((c) => c.conversationId)
        .toSorted()
    expect(await ids()).toEqual(['conv_kept'])
    expect(await ids('only')).toEqual(['conv_gone'])
    expect(await ids('include')).toEqual(['conv_gone', 'conv_kept'])
  })

  it('refuses a limit below 1', async () => {
    await expect(searchConversations(driver, TENANT, { limit: 0 })).rejects.toThrow(RangeError)
  })
})

describe('parseTime / parseLimit', () => {
  it('reads an ISO date or epoch milliseconds, and refuses anything else', () => {
    expect(parseTime('2026-12-01', 'since')).toBe(Date.UTC(2026, 11, 1))
    expect(parseTime('1700000000000', 'since')).toBe(1_700_000_000_000)
    expect(() => parseTime('last tuesday', 'since')).toThrow(TypeError)
    expect(() => parseTime('', 'since')).toThrow(TypeError)
  })

  it('reads a whole number of 1 or more', () => {
    expect(parseLimit('50', 'limit')).toBe(50)
    expect(() => parseLimit('0', 'limit')).toThrow(TypeError)
    expect(() => parseLimit('2.5', 'limit')).toThrow(TypeError)
    expect(() => parseLimit('ten', 'limit')).toThrow(TypeError)
  })
})
