import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { scoreRun } from './score.js'

describe('scoreRun', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('the default scorers write a row for a completed run', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const scores = await scoreRun(driver, SCOPE, runId)
    expect(scores.length).toBeGreaterThan(0)
    expect(scores.every((row) => row.runId === runId)).toBe(true)
    const completed = scores.find((row) => row.scorerId === 'whorl/run-completed')
    expect(completed?.outcome.state).toBe('scored')
  })

  it('leaves no checkpoint on the driver', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    await scoreRun(driver, SCOPE, runId)
    await scoreRun(driver, SCOPE, runId)

    const streams = await driver.listStreams(SCOPE)
    const checkpoints = await Promise.all(streams.map((stream) => driver.listCheckpoints(stream)))
    expect(checkpoints.flat()).toEqual([])
  })
})
