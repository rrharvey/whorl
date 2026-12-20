import { conversationId, principalId, runId, tenantId, traceId } from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import type { LogRecord, StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { watchReaderLag } from './lag-watch.js'
import { faultAt } from './narrow.test-support.js'
import { MemoryDiagnosticSink } from './sink.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const STREAM: StreamId = {
  scope: 'run',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
  runId: runId('run_1'),
}

const watches: Array<{ stop: () => void }> = []
const drivers: MemoryDriver[] = []

afterEach(async () => {
  for (const watching of watches) watching.stop()
  watches.length = 0
  for (const driver of drivers) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- teardown, one at a time
    await driver.close()
  }
  drivers.length = 0
})

function newDriver(): MemoryDriver {
  const driver = new MemoryDriver()
  drivers.push(driver)
  return driver
}

async function fill(driver: MemoryDriver, count: number): Promise<void> {
  const records: LogRecord[] = Array.from({ length: count }, (_unused, index) => ({
    seq: index + 1,
    bytes: encodeEvent({
      id: eventId(`evt_${index + 1}`),
      type: 'step.started',
      ev: 1,
      v: 1,
      conversationId: CONVERSATION_ID,
      seq: index + 1,
      ts: 1000 + index,
      traceId: traceId('trace_1'),
      tenantId: TENANT_ID,
      initiator: 'model',
      principal: principalId('usr_1'),
      runId: runId('run_1'),
      durability: 'durable',
      payload: {},
    }),
  }))
  const { handle } = await driver.open(STREAM)
  await handle.append(records)
  await handle.close()
}

function watch(config: Parameters<typeof watchReaderLag>[0]): ReturnType<typeof watchReaderLag> {
  const created = watchReaderLag(config)
  watches.push(created)
  return created
}

describe('watchReaderLag', () => {
  it('says nothing about a reader that is caught up', async () => {
    const driver = newDriver()
    await fill(driver, 5)
    await driver.saveCheckpoint('audit', STREAM, 5)
    const sink = new MemoryDiagnosticSink()

    await watch({ driver, sink, readers: ['audit'], streams: [STREAM] }).sweep()

    expect(sink.records).toStrictEqual([])
  })

  it('reports a reader that has fallen behind', async () => {
    const driver = newDriver()
    await fill(driver, 10)
    await driver.saveCheckpoint('audit', STREAM, 3)
    const sink = new MemoryDiagnosticSink()

    await watch({ driver, sink, readers: ['audit'], streams: [STREAM] }).sweep()

    expect(sink.records).toHaveLength(1)
    const fault = faultAt(sink.records, 0)
    expect(fault.severity).toBe('warn')
    expect(fault.detail).toStrictEqual({
      kind: 'reader-lag',
      reader: 'audit',
      checkpointSeq: 3,
      tailSeq: 10,
      lag: 7,
    })
  })

  /**
   * The shape of the one configuration mistake this subsystem can cause.
   * A reader listed in the deletion register with no checkpoint counts as 0 and
   * holds everything — and looks exactly like a reader that has never got
   * started. What shows it is lag equal to the whole stream.
   */
  it('reports a registered reader that has never saved a checkpoint', async () => {
    const driver = newDriver()
    await fill(driver, 10)
    const sink = new MemoryDiagnosticSink()

    await watch({ driver, sink, readers: ['diagnostics'], streams: [STREAM] }).sweep()

    const fault = faultAt(sink.records, 0)
    expect(fault.detail).toMatchObject({ checkpointSeq: 0, tailSeq: 10, lag: 10 })
  })

  it('stays quiet below the threshold', async () => {
    const driver = newDriver()
    await fill(driver, 10)
    await driver.saveCheckpoint('audit', STREAM, 8)
    const sink = new MemoryDiagnosticSink()

    await watch({ driver, sink, readers: ['audit'], streams: [STREAM], threshold: 5 }).sweep()

    expect(sink.records).toStrictEqual([])
  })

  it('asks about every reader on every stream', async () => {
    const driver = newDriver()
    await fill(driver, 4)
    const sink = new MemoryDiagnosticSink()

    await watch({ driver, sink, readers: ['audit', 'metrics'], streams: [STREAM] }).sweep()

    expect(sink.records).toHaveLength(2)
  })

  it('reports a check it could not do', async () => {
    const driver = newDriver()
    await fill(driver, 4)
    const sink = new MemoryDiagnosticSink()
    driver.loadCheckpoint = () => Promise.reject(new Error('the database is gone'))

    await watch({ driver, sink, readers: ['audit'], streams: [STREAM] }).sweep()

    const fault = faultAt(sink.records, 0)
    expect(fault.severity).toBe('error')
    expect(fault.detail).toMatchObject({ kind: 'other' })
  })

  it('stops asking once stopped', async () => {
    const driver = newDriver()
    await fill(driver, 10)
    const sink = new MemoryDiagnosticSink()
    const watching = watch({ driver, sink, readers: ['audit'], streams: [STREAM] })

    watching.stop()
    await watching.sweep()

    expect(sink.records).toStrictEqual([])
  })
})
