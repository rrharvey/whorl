import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clockTools, recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import { listRuns, runTrace } from './runs.js'

describe('listRuns / runTrace', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('lists a completed run with a start and end timestamp', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const runs = await listRuns(driver, SCOPE)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.runId).toBe(runId)
    expect(runs[0]?.outcome).toBe('completed')
    expect(runs[0]?.startedAt).toBeDefined()
    expect(runs[0]?.endedAt).toBeDefined()
    expect(runs[0]?.endedAt).toBeGreaterThanOrEqual(runs[0]?.startedAt ?? 0)
    expect(runs[0]?.runKind).toBe('conversation')
  })

  it('a trace names the tool, counts the call, and carries its recorded duration', async () => {
    const { registry } = clockTools()
    const runId = await recordTurn(
      driver,
      scriptedModel([
        { text: 'checking', toolCalls: [{ id: 'call_1', name: 'clock', args: {} }] },
        { text: 'noon' },
      ]),
      'what time is it',
      { tools: registry },
    )

    const trace = await runTrace(driver, SCOPE, runId)
    expect(trace.outcome).toBe('completed')
    expect(trace.modelCalls).toBe(2)
    expect(trace.toolCalls).toBe(1)
    expect(trace.stepCount).toBe(2)

    const completed = trace.entries.find((entry) => entry.type === 'tool.call.completed')
    expect(completed?.name).toBe('clock')
    expect(completed?.durationMs).toBeGreaterThanOrEqual(0)
    expect(completed?.stepIndex).toBe(0)
    // The step's id, which a host keys its own records by, is on every event of the step.
    const started = trace.entries.find((entry) => entry.type === 'step.started')
    expect(started?.stepId).toBeDefined()
    expect(completed?.stepId).toBe(started?.stepId)

    // Every entry is in ascending seq order — the whole point of a trace.
    const seqs = trace.entries.map((entry) => entry.seq)
    expect(seqs).toEqual(seqs.toSorted((a, b) => a - b))
  })
})
