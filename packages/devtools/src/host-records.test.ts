import { runId } from '@rrharvey/whorl-events'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'
import {
  conversationHostRecords,
  runHostRecords,
  runsBeneath,
  type HostRecord,
  type HostRecordsProvider,
} from './host-records.js'
import { listRuns } from './runs.js'

const run = (id: string, parent?: string) => ({
  runId: runId(id),
  ...(parent === undefined ? {} : { parentRunId: runId(parent) }),
})

const forecast = (id: string, ts: number, ofRun: string): HostRecord => ({
  id,
  ts,
  runId: runId(ofRun),
  kind: 'search',
  label: 'forecast-api',
})

describe('runsBeneath', () => {
  it('follows the chain down, even when a child is listed before its parent', () => {
    const runs = [run('run_grandchild', 'run_child'), run('run_child', 'run_top'), run('run_top')]
    expect(runsBeneath(runs, runId('run_top'))).toEqual(['run_top', 'run_child', 'run_grandchild'])
  })

  it('leaves out a sibling run and the run above', () => {
    const runs = [run('run_top'), run('run_child', 'run_top'), run('run_other')]
    expect(runsBeneath(runs, runId('run_child'))).toEqual(['run_child'])
  })
})

describe('asking a host for its records', () => {
  let driver: SqliteDriver

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    await recordTurn(driver, scriptedModel([{ text: 'sunny' }]), 'what is the forecast?')
  })

  afterEach(async () => {
    await driver.close()
  })

  it('asks for the run named and answers oldest first', async () => {
    const [recorded] = await listRuns(driver, SCOPE)
    if (recorded === undefined) throw new Error('the fixture recorded no run')
    const asked: string[][] = []
    const provider: HostRecordsProvider = async (_scope, runIds) => {
      asked.push(runIds.map(String))
      return [
        forecast('later', 20, String(recorded.runId)),
        forecast('earlier', 10, String(recorded.runId)),
      ]
    }

    const records = await runHostRecords(driver, SCOPE, recorded.runId, provider)
    expect(asked).toEqual([[String(recorded.runId)]])
    expect(records.map((record) => record.id)).toEqual(['earlier', 'later'])
  })

  it('asks once for every run in the conversation', async () => {
    const asked: number[] = []
    const provider: HostRecordsProvider = async (_scope, runIds) => {
      asked.push(runIds.length)
      return []
    }
    await conversationHostRecords(driver, SCOPE, provider)
    expect(asked).toEqual([1])
  })

  it('answers with nothing when the host keeps no records', async () => {
    expect(await conversationHostRecords(driver, SCOPE, undefined)).toEqual([])
  })
})
