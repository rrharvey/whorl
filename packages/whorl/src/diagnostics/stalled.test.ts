import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import type { LogRecord, StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { findStalledRuns, MODEL_REQUEST_STARTED } from './stalled.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const SCOPE = { tenantId: TENANT_ID, conversationId: CONVERSATION_ID }

const drivers: MemoryDriver[] = []

afterEach(async () => {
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

function runStream(id: string): StreamId {
  return {
    scope: 'run',
    tenantId: TENANT_ID,
    conversationId: CONVERSATION_ID,
    runId: runId(id),
  }
}

function event(type: string, seq: number, run: string): RunScopedEvent {
  return {
    id: eventId(`evt_${run}_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: traceId('trace_1'),
    tenantId: TENANT_ID,
    initiator: 'model',
    principal: principalId('usr_1'),
    runId: runId(run),
    durability: 'durable',
    payload: {},
  }
}

async function write(
  driver: MemoryDriver,
  stream: StreamId,
  types: readonly string[],
  run: string,
): Promise<void> {
  const records: LogRecord[] = types.map((type, index) => ({
    seq: index + 1,
    bytes: encodeEvent(event(type, index + 1, run)),
  }))
  const { handle } = await driver.open(stream)
  await handle.append(records)
  await handle.close()
}

describe('findStalledRuns', () => {
  it('finds a run whose stream ends on an open model call', async () => {
    const driver = newDriver()
    await write(driver, runStream('run_1'), ['run.started', MODEL_REQUEST_STARTED], 'run_1')

    const stalled = await findStalledRuns({ driver, scope: SCOPE })

    expect(stalled).toHaveLength(1)
    expect(stalled[0]?.lastType).toBe(MODEL_REQUEST_STARTED)
    expect(stalled[0]?.lastSeq).toBe(2)
    expect(stalled[0]?.lastTs).toBe(1002)
  })

  it('leaves a run that finished its call alone', async () => {
    const driver = newDriver()
    await write(
      driver,
      runStream('run_1'),
      ['run.started', MODEL_REQUEST_STARTED, 'model.response.completed'],
      'run_1',
    )

    expect(await findStalledRuns({ driver, scope: SCOPE })).toStrictEqual([])
  })

  it('finds the stalled run among several', async () => {
    const driver = newDriver()
    await write(driver, runStream('run_1'), ['run.started', 'run.completed'], 'run_1')
    await write(driver, runStream('run_2'), ['run.started', MODEL_REQUEST_STARTED], 'run_2')
    await write(driver, runStream('run_3'), ['run.started'], 'run_3')

    const stalled = await findStalledRuns({ driver, scope: SCOPE })

    expect(stalled).toHaveLength(1)
    expect(stalled[0]?.stream).toMatchObject({ runId: 'run_2' })
  })

  /** It has no spans, and it is meant to sit idle between turns. */
  it('skips the conversation stream', async () => {
    const driver = newDriver()
    const conversationStream: StreamId = {
      scope: 'conversation',
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
    }
    // The same type a run stream would be flagged for, on the stream that is
    // never asked about.
    const conversationScoped: ConversationScopedEvent = {
      id: eventId('evt_conv_1'),
      type: MODEL_REQUEST_STARTED,
      ev: 1,
      v: 1,
      conversationId: CONVERSATION_ID,
      seq: 1,
      ts: 1001,
      traceId: traceId('trace_1'),
      tenantId: TENANT_ID,
      initiator: 'system',
      principal: principalId('usr_1'),
      durability: 'durable',
      payload: {},
    }
    const { handle } = await driver.open(conversationStream)
    await handle.append([{ seq: 1, bytes: encodeEvent(conversationScoped) }])
    await handle.close()

    expect(await findStalledRuns({ driver, scope: SCOPE })).toStrictEqual([])
  })

  it('takes a list of types the host says leave a span open', async () => {
    const driver = newDriver()
    await write(driver, runStream('run_1'), ['run.started', 'tool.call.started'], 'run_1')

    expect(await findStalledRuns({ driver, scope: SCOPE })).toStrictEqual([])
    const stalled = await findStalledRuns({
      driver,
      scope: SCOPE,
      openSpanTypes: ['tool.call.started'],
    })
    expect(stalled).toHaveLength(1)
  })

  it('says nothing about a conversation with no runs', async () => {
    expect(await findStalledRuns({ driver: newDriver(), scope: SCOPE })).toStrictEqual([])
  })
})
