import { staticPriceSheet } from '@rrharvey/whorl-metrics'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { conversationCost, runCost } from './cost.js'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'

describe('conversationCost / runCost', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('reads tokens with no price sheet, unpriced', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { totals } = await runCost(driver, SCOPE, runId)
    expect(totals.modelCalls).toBe(1)
    expect(totals.inputTokens).toBe(10)
    expect(totals.outputTokens).toBe(5)
    expect(totals.unpriced).toBe(1)
  })

  it('prices a call when a sheet is given, and conversation totals match run totals for one run', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const prices = staticPriceSheet({
      version: 'test@1',
      prices: { 'fake/fake-model': { inputPerMillion: 1, outputPerMillion: 2 } },
    })

    const run = await runCost(driver, SCOPE, runId, { prices })
    const conversation = await conversationCost(driver, SCOPE, { prices })
    expect(run.totals.unpriced).toBe(0)
    expect(run.totals.cost).toEqual(conversation.totals.cost)
  })

  it('leaves no checkpoint on the driver, and gives the same totals on a second call', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const first = await runCost(driver, SCOPE, runId)
    const second = await runCost(driver, SCOPE, runId)
    await conversationCost(driver, SCOPE)

    expect(second.totals).toEqual(first.totals)
    const streams = await driver.listStreams(SCOPE)
    const checkpoints = await Promise.all(streams.map((stream) => driver.listCheckpoints(stream)))
    expect(checkpoints.flat()).toEqual([])
  })
})
