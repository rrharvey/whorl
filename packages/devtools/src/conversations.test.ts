import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationTree, listConversations } from './conversations.js'
import {
  clockTools,
  PRINCIPAL,
  recordTurn,
  scriptedModel,
  SCOPE,
  TENANT,
} from './fixtures.test-support.js'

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
