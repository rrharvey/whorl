import { beforeEach, describe, expect, it } from 'vitest'
import { runId as toRunId } from '@rrharvey/whorl-events'
import type { StorageDriver } from '@rrharvey/whorl-log'
import { MemoryDriver } from '@rrharvey/whorl-memory'
import { listRecordedRuns, selectForCapture, type RecordedRun } from './sample.js'
import { countingTools, recordRun, SOURCE_SCOPE, type ScriptedStep } from './replay.test-support.js'

const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'two hits' },
]

function run(id: string, outcome: RecordedRun['outcome'], parent?: string): RecordedRun {
  return {
    runId: toRunId(id),
    outcome,
    ...(parent === undefined ? {} : { parentRunId: toRunId(parent) }),
  }
}

describe('selectForCapture', () => {
  it('takes one in every N successful runs and every failed one', () => {
    const runs = [
      run('run_1', 'completed'),
      run('run_2', 'failed'),
      run('run_3', 'completed'),
      run('run_4', 'completed'),
      run('run_5', 'completed'),
      run('run_6', 'cancelled'),
      run('run_7', 'completed'),
    ]

    const picked = selectForCapture(runs, { everyNthSuccess: 3 })

    // The successes are runs 1, 3, 4, 5 and 7, and every third of those is
    // taken — so run 1 and run 5. Both endings that were not a success come
    // along whole.
    expect(picked.map((one) => one.runId)).toStrictEqual(['run_1', 'run_2', 'run_5', 'run_6'])
  })

  it('takes only the failures when the rule says none of the successes', () => {
    const runs = [run('run_1', 'completed'), run('run_2', 'failed')]

    expect(selectForCapture(runs, { everyNthSuccess: 0 }).map((one) => one.runId)).toStrictEqual([
      'run_2',
    ])
  })

  it('leaves failures out when the rule says so', () => {
    const runs = [run('run_1', 'completed'), run('run_2', 'failed')]

    expect(
      selectForCapture(runs, { everyNthSuccess: 1, captureFailures: false }).map(
        (one) => one.runId,
      ),
    ).toStrictEqual(['run_1'])
  })

  it('leaves sub-runs and unfinished runs alone', () => {
    const runs = [
      run('run_1', 'completed'),
      run('run_2', 'failed', 'run_1'),
      run('run_3', 'unfinished'),
    ]

    // A compaction is part of its parent's exchange, and a run still going has
    // no ending to cut a case at.
    expect(selectForCapture(runs, { everyNthSuccess: 1 }).map((one) => one.runId)).toStrictEqual([
      'run_1',
    ])
  })

  it('picks the same runs twice over the same list', () => {
    const runs = [run('run_1', 'completed'), run('run_2', 'completed'), run('run_3', 'completed')]
    const rule = { everyNthSuccess: 2 }

    expect(selectForCapture(runs, rule)).toStrictEqual(selectForCapture(runs, rule))
  })
})

describe('listRecordedRuns', () => {
  let driver: StorageDriver

  beforeEach(() => {
    driver = new MemoryDriver()
  })

  it('reads how each recorded run in a conversation ended', async () => {
    const { registry } = countingTools()
    const good = await recordRun(driver, SEARCHED, registry)
    // One step against a script that asks for a tool, so the run runs out.
    const bad = await recordRun(driver, SEARCHED, registry, { maxSteps: 1 })

    const runs = await listRecordedRuns(driver, SOURCE_SCOPE)
    const byId = new Map(runs.map((one) => [one.runId, one.outcome]))

    expect(byId.get(good.runId)).toBe('completed')
    // The run asked for a second step it was not allowed, and failed there.
    expect(byId.get(bad.runId)).toBe('failed')
    // "Every failure and none of the successes" reads straight off the rule.
    expect(selectForCapture(runs, { everyNthSuccess: 0 }).map((one) => one.runId)).toStrictEqual([
      bad.runId,
    ])
  })
})
