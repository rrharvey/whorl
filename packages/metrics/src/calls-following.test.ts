/**
 * Following recorded calls without keeping them: a household's background
 * conversation takes a run stream per model call and never ends, so what the
 * metrics projection holds and reads for it must not grow with the calls.
 *
 * Everything here is real: the memory driver, `recordModelCall`, and the
 * metrics projection. The driver is wrapped only to count what is asked of it.
 */

import { conversationId, principalId, tenantId, traceId, type RunId } from '@rrharvey/whorl-events'
import {
  StreamHub,
  type ConversationScope,
  type LogRecord,
  type StreamId,
} from '@rrharvey/whorl-log'
import { MemoryDriver } from '@rrharvey/whorl-memory'
import { recordModelCall } from '@rrharvey/whorl-run'
import { afterEach, describe, expect, it } from 'vitest'
import { createMetricsProjection } from './projection.js'
import { MemoryMetricsStore } from './store.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('household_1'),
  conversationId: conversationId('background_household_1'),
}
const CONTEXT = {
  traceId: traceId('trace_1'),
  initiator: 'system' as const,
  principal: principalId('usr_1'),
}
const USAGE = { normalized: { inputTokens: 10, outputTokens: 1 }, provider: {} }

/** A memory driver that counts the reads and listings asked of it. */
class CountingDriver extends MemoryDriver {
  runReads = 0
  listCalls = 0
  rowsListed = 0

  override read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    if (stream.scope === 'run') this.runReads += 1
    return super.read(stream, fromSeq, limit)
  }

  override async listStreams(
    scope: ConversationScope,
    options?: { readonly after?: StreamId },
  ): Promise<readonly StreamId[]> {
    this.listCalls += 1
    const listed = await super.listStreams(scope, options)
    this.rowsListed += listed.length
    return listed
  }
}

const open: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a hub's reads settle before its driver closes
    await closeable.close()
  }
  open.length = 0
})

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling is the point
    await settle(5)
  }
}

/**
 * Waits until `read` gives the same number three samples running. A late release
 * under load shows up as a count that is still moving, so what is measured after
 * this is the steady state and not a guess at when it began.
 */
async function quiet(read: () => number, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  let last = -1
  let same = 0
  while (same < 3) {
    if (Date.now() > deadline) throw new Error('never went quiet')
    // oxlint-disable-next-line eslint/no-await-in-loop -- sampling is the point
    await settle(20)
    const now = read()
    same = now === last ? same + 1 : 0
    last = now
  }
}

function rig() {
  const driver = new CountingDriver()
  open.push(driver)
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  const store = new MemoryMetricsStore()
  const metrics = createMetricsProjection({ driver, hub, store, discoveryIntervalMs: 10 })
  open.push({ close: () => metrics.stop() })
  return { driver, store, metrics }
}

const record = (driver: CountingDriver, label: string, onRunOpened?: (id: RunId) => void) =>
  recordModelCall(
    { driver, scope: SCOPE, context: CONTEXT, ...(onRunOpened ? { onRunOpened } : {}) },
    { providerId: 'anthropic', model: 'claude-haiku-5-5', body: JSON.stringify({ label }) },
    () => Promise.resolve({ value: label, usage: USAGE, body: '{}' }),
  )

describe('following a conversation that takes a run stream per model call', () => {
  const steady = async (calls: number) => {
    const { driver, store, metrics } = rig()
    for (let n = 0; n < calls; n += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, so the streams are created in order
      await record(driver, `call ${n}`)
    }
    await metrics.followConversation(SCOPE)
    // Every call has ended and been metered, and then let go. What is left is the
    // work done every interval from now on.
    await until(() => store.records().filter((row) => row.kind === 'model-call').length === calls)
    await quiet(() => driver.runReads)
    const reads = driver.runReads
    const rows = driver.rowsListed
    const lists = driver.listCalls
    await settle(150)
    return {
      metered: store.records().filter((row) => row.kind === 'model-call').length,
      reads: driver.runReads - reads,
      rowsPerList: (driver.rowsListed - rows) / Math.max(1, driver.listCalls - lists),
    }
  }

  it('does the same work for 300 calls as for 10, and reads no finished call again', async () => {
    const few = await steady(10)
    const many = await steady(300)

    expect(few.metered).toBe(10)
    expect(many.metered).toBe(300)
    expect(few.reads).toBe(0)
    expect(many.reads).toBe(0)
    expect(many.rowsPerList).toBeLessThanOrEqual(16)
  })

  it('needs no follower for the conversation at all when each call is followed by its run', async () => {
    const { driver, store, metrics } = rig()
    const followed: Promise<void>[] = []
    for (let n = 0; n < 40; n += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, so the streams are created in order
      await record(driver, `call ${n}`, (id) => {
        followed.push(metrics.follow({ scope: 'run', ...SCOPE, runId: id }))
      })
    }
    await Promise.all(followed)
    await until(() => store.records().filter((row) => row.kind === 'model-call').length === 40)
    await quiet(() => driver.runReads)

    // Every call was metered, and nothing is followed now: no listing is ever
    // made, and no finished run is polled.
    expect(store.records().filter((row) => row.kind === 'model-call')).toHaveLength(40)
    expect(driver.listCalls).toBe(0)
    const reads = driver.runReads
    await settle(80)
    expect(driver.runReads).toBe(reads)
  })
})
