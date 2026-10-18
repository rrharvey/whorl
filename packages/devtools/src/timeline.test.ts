import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clockTools, recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { conversationTimeline } from './timeline.js'

describe('conversationTimeline', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('merges the conversation stream and the run streams into one ordered list', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const timeline = await conversationTimeline(driver, SCOPE)
    const types = timeline.events.map((event) => event.type)
    expect(types[0]).toBe('message.appended') // the user's message opens the record
    expect(types).toContain('run.started')
    expect(types).toContain('context.assembled')
    expect(types.filter((type) => type === 'message.appended')).toHaveLength(2)

    const ordered = timeline.events.every(
      (event, index) => index === 0 || (timeline.events[index - 1]?.ts ?? 0) <= event.ts,
    )
    expect(ordered).toBe(true)
    expect(timeline.events.filter((event) => event.runId === runId).length).toBeGreaterThan(0)
  })

  it('stamps a message event with the node it appended and that node’s parent', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const messages = (await conversationTimeline(driver, SCOPE)).events.filter(
      (event) => event.type === 'message.appended',
    )
    expect(messages[0]?.role).toBe('user')
    expect(messages[0]?.parentNodeId).toBeUndefined()
    expect(messages[1]?.role).toBe('assistant')
    expect(messages[1]?.parentNodeId).toBe(messages[0]?.nodeId)
  })

  it('reports each run with the message it read from and what it did', async () => {
    const { registry } = clockTools()
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'tc_1', name: 'clock', args: {} }] },
        { text: 'it is noon' },
      ]),
      'what time is it',
      { tools: registry },
    )

    const timeline = await conversationTimeline(driver, SCOPE)
    const run = timeline.runs.find((candidate) => candidate.runId === runId)
    expect(run?.outcome).toBe('completed')
    expect(run?.stepCount).toBe(2)
    expect(run?.modelCalls).toBe(2)
    expect(run?.toolCalls).toBe(1)

    // The run read from the user's message, which is the head it assembled on.
    const firstMessage = timeline.events.find((event) => event.type === 'message.appended')
    expect(run?.headNodeId).toBe(firstMessage?.nodeId)
  })

  it('ties a message a run wrote back to that run', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const messages = (await conversationTimeline(driver, SCOPE)).events.filter(
      (event) => event.type === 'message.appended',
    )
    // The person typed the first one; the run wrote the second.
    expect(messages[0]?.causedByRunId).toBeUndefined()
    expect(messages[1]?.causedByRunId).toBe(runId)
    expect(messages[1]?.runId).toBeUndefined()
  })

  it('numbers the runs from 1, in the order they were recorded', async () => {
    const first = await recordTurn(driver, scriptedModel([{ text: 'one' }]), 'hello')
    const second = await recordTurn(driver, scriptedModel([{ text: 'two' }]), 'again')

    const { runs } = await conversationTimeline(driver, SCOPE)
    expect(runs.map((run) => run.sequence)).toEqual([1, 2])
    expect(runs.find((run) => run.runId === first)?.sequence).toBe(1)
    expect(runs.find((run) => run.runId === second)?.sequence).toBe(2)
  })

  it('is empty for a conversation nothing was ever written to', async () => {
    const timeline = await conversationTimeline(driver, SCOPE)
    expect(timeline.events).toEqual([])
    expect(timeline.runs).toEqual([])
  })
})
