import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlDiagnosticSink } from '@rharvey/whorl/diagnostics'
import { conversationId, tenantId } from '@rharvey/whorl/events'
import type { StorageDriver, StreamId } from '@rharvey/whorl/log'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { healthReport } from './health.js'
import { recordTurn, scriptedModel, SCOPE } from './fixtures.test-support.js'

const STREAM = { scope: 'conversation', ...SCOPE } as const

/** Cuts a finished run's stream off after its model request, as if nothing came back. */
async function cutAtRequest(driver: SqliteDriver): Promise<StorageDriver> {
  const run = (await driver.listStreams(SCOPE)).find((stream) => stream.scope === 'run')
  if (run === undefined) throw new Error('the turn wrote no run stream')
  const records = await driver.read(run, 1, 100)
  const at = records.findIndex((record) =>
    new TextDecoder().decode(record.bytes).includes('"model.request.started"'),
  )
  if (at < 0) throw new Error('the run asked the model nothing')
  const cut = new SqliteDriver({ path: ':memory:' })
  const { handle } = await cut.open(run satisfies StreamId)
  await handle.append(records.slice(0, at + 1))
  await handle.close()
  return cut
}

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

  it('calls a run stalled only once its model call has gone unanswered for two minutes', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const cut = await cutAtRequest(driver)
    try {
      const probe = await healthReport(cut, SCOPE, { now: () => Number.MAX_SAFE_INTEGER })
      const startedAt = Number.MAX_SAFE_INTEGER - (probe.stalledRuns[0]?.ageMs ?? 0)

      // A model that is still answering looks the same in the log, so a short
      // wait is not news.
      const early = await healthReport(cut, SCOPE, { now: () => startedAt + 119_999 })
      expect(early.stalledRuns).toEqual([])

      const late = await healthReport(cut, SCOPE, { now: () => startedAt + 120_000 })
      expect(late.stalledRuns).toMatchObject([
        { lastType: 'model.request.started', ageMs: 120_000 },
      ])
    } finally {
      await cut.close()
    }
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
