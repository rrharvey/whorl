import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlDiagnosticSink } from '@rrharvey/whorl/diagnostics'
import { conversationId, tenantId } from '@rrharvey/whorl/events'
import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { healthReport } from './health.js'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'

const STREAM = { scope: 'conversation', ...SCOPE } as const

describe('healthReport', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('a completed run is neither stalled nor holding an expired suspension', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const report = await healthReport(driver, SCOPE)
    expect(report.stalledRuns).toHaveLength(0)
    expect(report.expiredSuspensions).toHaveLength(0)
  })

  it('reports no lag for a stream nothing has ever read', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const report = await healthReport(driver, SCOPE)
    expect(report.readerLag).toHaveLength(0)
    expect(report.notStarted).toHaveLength(0)
  })

  it('reports lag for every reader that has saved a place, whatever its name', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    await driver.saveCheckpoint('word-count', STREAM, 1)

    const report = await healthReport(driver, SCOPE)
    expect(report.readerLag.map((lag) => lag.reader)).toEqual(['word-count'])
    expect(report.readerLag[0]?.checkpointSeq).toBe(1)
    expect(report.readerLag[0]?.lag).toBeGreaterThan(0)
  })

  it('lists a named reader that never saved a place as not started, with no lag', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    await driver.saveCheckpoint('word-count', STREAM, 1)

    const report = await healthReport(driver, SCOPE, { readers: ['word-count', 'nobody-yet'] })
    expect(report.readerLag.map((lag) => lag.reader)).toEqual(['word-count'])
    expect(report.notStarted).toEqual(['nobody-yet'])
  })

  it('leaves out a reader the caller did not name', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    await driver.saveCheckpoint('word-count', STREAM, 1)

    const report = await healthReport(driver, SCOPE, { readers: [] })
    expect(report.readerLag).toHaveLength(0)
    expect(report.notStarted).toHaveLength(0)
  })

  it('a run stream that only opened, with nothing appended, stalls nobody — it is simply not there yet', async () => {
    // Reading a conversation nobody ever wrote to should not throw.
    const empty = {
      tenantId: tenantId('acme'),
      conversationId: conversationId('conv_empty'),
    }
    const report = await healthReport(driver, empty)
    expect(report.stalledRuns).toHaveLength(0)
  })

  it('with no diagnostics file, faults is absent rather than empty', async () => {
    const report = await healthReport(driver, SCOPE)
    expect(report.faults).toBeUndefined()
  })

  it('with a diagnostics file, faults reads its tail', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'whorl-devtools-health-'))
    const file = join(dir, 'diagnostics.jsonl')
    try {
      const sink = new JsonlDiagnosticSink({ path: file })
      sink.emit({
        kind: 'fault',
        at: 1,
        severity: 'error',
        detail: { kind: 'other', message: 'boom' },
      })
      await sink.flush()
      await sink.close()

      const report = await healthReport(driver, SCOPE, { diagnosticsFile: file })
      expect(report.faults).toHaveLength(1)
      expect(report.faults?.[0]?.kind).toBe('fault')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
