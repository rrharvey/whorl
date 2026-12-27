/**
 * Following compactions without keeping them. Each compaction is whorl's own
 * model call on the conversation, written as a sub-run with a stream of its
 * own. A long conversation that compacts again and again gains a run stream
 * each time, so what the metrics projection holds and reads for it must not
 * grow with the compactions.
 *
 * Everything here is real: the memory driver, `compactRange` driving a child
 * turn through `runTurn`, and the metrics projection. The driver is wrapped
 * only to count what is asked of it.
 */

import { openConversation, type ConversationWriter } from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type NodeId,
  type RunId,
} from '../events/index.js'
import { StreamHub, type ConversationScope, type LogRecord, type StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  RUN_COMPLETED,
  RUN_STARTED,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
  type RunStartedPayload,
} from '../run/index.js'
import { compactRange } from '../run/compaction.js'
import { openRun } from '../run/writer.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createMetricsProjection } from './projection.js'
import { MemoryMetricsStore } from './store.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_1'),
}
const CONTEXT = {
  traceId: traceId('trace_1'),
  initiator: 'system' as const,
  principal: principalId('usr_1'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify({ model: input.model })),
      modelSettings: input.modelSettings,
    }
  },
}

/** Answers every summary request with the same short summary. */
const adapter: ModelAdapter = {
  providerId: 'fake',
  send(): Promise<ModelResponse> {
    return Promise.resolve({
      parts: [inlineText('a summary', ['model-output'])],
      stopReason: 'end',
      usage: { normalized: { inputTokens: 10, outputTokens: 1 }, provider: {} },
      deltaCount: 0,
    })
  },
}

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

/** A conversation with two messages, the range every compaction here summarizes. */
async function twoMessages(driver: CountingDriver): Promise<{
  readonly conversation: ConversationWriter
  readonly from: NodeId
  readonly to: NodeId
}> {
  const conversation = await openConversation(driver, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => 1_770_000_000_000,
  })
  const first = await conversation.appendMessage({
    ...CONTEXT,
    initiator: 'user',
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('what is the weather in Lisbon')],
  })
  if (!first.ok) throw new Error('setup failed')
  const second = await conversation.appendMessage({
    ...CONTEXT,
    expectedHeadNodeId: first.head,
    role: 'assistant',
    parts: [inlineText('sunny, 24 degrees')],
  })
  if (!second.ok) throw new Error('setup failed')
  return { conversation, from: first.head, to: second.head }
}

/**
 * Compacts the same range `count` times inside one run, then ends that run.
 * Each compaction leaves a sub-run that has already ended. Gives back the
 * parent run and every sub-run, in the order they were written.
 */
async function compactions(
  driver: CountingDriver,
  count: number,
  started: RunStartedPayload = { runKind: 'conversation' },
): Promise<{ readonly parent: RunId; readonly children: readonly RunId[] }> {
  const { conversation, from, to } = await twoMessages(driver)
  const parent = await openRun(driver, conversation, CONTEXT)
  parent.stage(RUN_STARTED, started)
  const children: RunId[] = []
  for (let n = 0; n < count; n += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, so the streams are created in order
    const outcome = await compactRange(
      parent,
      { fromNodeId: from, toNodeId: to, instructions: 'summarize the above' },
      {
        driver,
        conversation,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter,
        model: 'fake-1',
        modelSettings: { maxOutputTokens: 64 },
        assembly: { budgetLimit: 100_000 },
        now: () => 1_770_000_000_000,
      },
    )
    if (!outcome.ok) throw new Error(`compaction ${n} failed: ${outcome.message}`)
    children.push(outcome.childRunId)
  }
  const ended = parent.stage(RUN_COMPLETED, { stepCount: 0 })
  await parent.flushThrough(ended.seq)
  await parent.close()
  return { parent: parent.runId, children }
}

const metered = (store: MemoryMetricsStore): number =>
  store.records().filter((row) => row.kind === 'model-call').length

describe('following a conversation that takes a run stream per compaction', () => {
  const steady = async (count: number) => {
    const { driver, store, metrics } = rig()
    await compactions(driver, count)
    await metrics.followConversation(SCOPE)
    // Every compaction has ended and been metered, and then let go. What is
    // left is the work done every interval from now on.
    await until(() => metered(store) === count)
    await quiet(() => driver.runReads)
    const reads = driver.runReads
    const rows = driver.rowsListed
    const lists = driver.listCalls
    await settle(150)
    return {
      metered: metered(store),
      reads: driver.runReads - reads,
      rowsPerList: (driver.rowsListed - rows) / Math.max(1, driver.listCalls - lists),
    }
  }

  it('does the same work for 100 compactions as for 10, and reads no finished one again', async () => {
    const few = await steady(10)
    const many = await steady(100)

    expect(few.metered).toBe(10)
    expect(many.metered).toBe(100)
    expect(few.reads).toBe(0)
    expect(many.reads).toBe(0)
    expect(many.rowsPerList).toBeLessThanOrEqual(16)
  })

  it('charges an experiment for the summary its trial requested', async () => {
    const { driver, store, metrics } = rig()
    const experimentRef = 'exp_1'
    const { parent } = await compactions(driver, 1, {
      runKind: 'eval',
      eval: { sourceCaseRef: 'case_1', experimentRef },
    })
    await metrics.followConversation(SCOPE)

    // The trial made no model call of its own. Only the summary spent tokens.
    const trial = store.totals({ runId: parent })
    expect(trial).toMatchObject({ modelCalls: 1, inputTokens: 10, outputTokens: 1, unpriced: 1 })
    expect(store.totals({ experimentRef })).toEqual(trial)
    expect(store.totals({ experimentRef, includeSubRuns: false })).toMatchObject({
      runs: 1,
      modelCalls: 0,
    })
  })

  it('needs no follower for the conversation when each sub-run is followed by its id', async () => {
    const { driver, store, metrics } = rig()
    const { parent, children } = await compactions(driver, 40)
    // A turn looks for earlier compactions by listing the conversation's
    // streams, so the count starts once the writing is done.
    driver.listCalls = 0
    await Promise.all(
      [parent, ...children].map((runId) => metrics.follow({ scope: 'run', ...SCOPE, runId })),
    )
    await until(() => metered(store) === 40)
    await quiet(() => driver.runReads)

    // Every compaction was metered against the run that asked for it, and
    // nothing is followed now: no listing is ever made, and no finished run is
    // polled.
    const rows = store.records().filter((row) => row.kind === 'model-call')
    expect(rows).toHaveLength(40)
    expect(store.totals({ runId: parent })).toMatchObject({ modelCalls: 40 })
    expect(driver.listCalls).toBe(0)
    const reads = driver.runReads
    await settle(80)
    expect(driver.runReads).toBe(reads)
  })
})
