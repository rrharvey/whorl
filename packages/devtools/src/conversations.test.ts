import { openConversation } from '@rrharvey/whorl-conversation'
import { conversationId } from '@rrharvey/whorl-events'
import { inlineText } from '@rrharvey/whorl-run'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationTree, listConversations, PREVIEW_LENGTH } from './conversations.js'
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
