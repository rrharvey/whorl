import {
  conversationId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
  type ConversationScopedEvent,
  type RunScopedEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { StreamHub, type LogRecord, type StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  inlineText,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_COMPLETED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  STEP_COMPLETED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_EXPIRED,
  type ModelRequestStartedPayload,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type RunStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallExpiredPayload,
} from '../run/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { staticPriceSheet } from './price.js'
import { createMetricsProjection } from './projection.js'
import { METRICS_VERSION, type MetricsRecord } from './record.js'
import { MemoryMetricsStore, totalUp } from './store.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')
const CHILD_RUN_ID = runId('run_child')
const STEP_ID = stepId('step_1')

const CONVERSATION_STREAM: StreamId = {
  scope: 'conversation',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
}
const RUN_STREAM: StreamId = {
  scope: 'run',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
  runId: RUN_ID,
}
const CHILD_STREAM: StreamId = { ...RUN_STREAM, runId: CHILD_RUN_ID }

const PRICES = staticPriceSheet({
  version: '2026-08-01',
  prices: {
    'anthropic/claude-sonnet-5': { inputPerMillion: 3, outputPerMillion: 15 },
  },
})

const REQUEST: ModelRequestStartedPayload = {
  providerId: 'anthropic',
  model: 'claude-sonnet-5',
  renderedBytes: 4096,
}

function response(overrides: Partial<ModelResponseCompletedPayload> = {}) {
  return {
    stopReason: 'end',
    usage: {
      normalized: { inputTokens: 1_000_000, outputTokens: 100_000 },
      provider: { account_id: 'acct_secret' },
    },
    firstTokenAt: 1010,
    lastTokenAt: 1020,
    deltaCount: 8,
    ...overrides,
  } satisfies ModelResponseCompletedPayload
}

function runEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
  stream: StreamId = RUN_STREAM,
): RunScopedEvent<string, TPayload> {
  const owner = stream.scope === 'run' ? stream.runId : RUN_ID
  return {
    id: eventId(`evt_${String(owner)}_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: PRINCIPAL,
    runId: owner,
    stepId: STEP_ID,
    durability: 'durable',
    payload,
  }
}

function conversationEvent<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
): ConversationScopedEvent<string, TPayload> {
  return {
    id: eventId(`evt_conv_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 2000 + seq,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: PRINCIPAL,
    durability: 'durable',
    payload,
  }
}

function encoded(event: RunScopedEvent | ConversationScopedEvent): LogRecord {
  return { seq: event.seq, bytes: encodeEvent(event) }
}

/** Narrows to one record kind, so a test can read the fields that kind actually has. */
function one<TKind extends MetricsRecord['kind']>(
  records: readonly MetricsRecord[],
  kind: TKind,
): Extract<MetricsRecord, { kind: TKind }> {
  const found = records.find(
    (record): record is Extract<MetricsRecord, { kind: TKind }> => record.kind === kind,
  )
  if (found === undefined) throw new Error(`no ${kind} record was written`)
  return found
}

const open: Array<{ close: () => Promise<void> }> = []

function newDriver(): MemoryDriver {
  const driver = new MemoryDriver()
  open.push(driver)
  return driver
}

function newHub(driver: MemoryDriver): StreamHub {
  // A short backstop so a test that waits for live records is not waiting on
  // the default schedule.
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  return hub
}

async function append(
  driver: MemoryDriver,
  stream: StreamId,
  records: readonly LogRecord[],
): Promise<void> {
  const { handle } = await driver.open(stream)
  await handle.append(records)
  await handle.close()
}

/** A whole turn on one run stream: run, step, request, response, tool, close. */
function wholeTurn(started: RunStartedPayload = { runKind: 'conversation' }): LogRecord[] {
  const completed: ToolCallCompletedPayload = {
    name: 'search',
    result: inlineText('found it', ['tool-io']),
    isError: false,
    durationMs: 42,
    fulfilledBy: { kind: 'tool' },
  }
  return [
    encoded(runEvent(RUN_STARTED, 1, started)),
    encoded(runEvent(STEP_STARTED, 2, { stepIndex: 0 })),
    encoded(runEvent(MODEL_REQUEST_STARTED, 3, REQUEST)),
    encoded(runEvent(MODEL_RESPONSE_COMPLETED, 4, response())),
    encoded({
      ...runEvent(TOOL_CALL_COMPLETED, 5, completed),
      toolCallId: toolCallId('call_1'),
    }),
    encoded(runEvent(STEP_COMPLETED, 6, { stepIndex: 0 })),
    encoded(runEvent(RUN_COMPLETED, 7, { stepCount: 1 })),
  ]
}

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

describe('metering a turn', () => {
  it('derives latency, time to first token, throughput and cost from the pair', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, wholeTurn())

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store,
      prices: PRICES,
    })
    await metrics.follow(RUN_STREAM)

    expect(store.records().map((record) => record.kind)).toEqual([
      'model-call',
      'tool-call',
      'step',
      'run',
    ])

    const call = one(store.records(), 'model-call')
    expect(call).toMatchObject({
      outcome: 'completed',
      providerId: 'anthropic',
      model: 'claude-sonnet-5',
      // Response at ts 1004, request at ts 1003.
      latencyMs: 1,
      // The adapter stamped the first token at 1010, seven after the request.
      ttftMs: 7,
      // 100k output tokens over ten milliseconds.
      outputTokensPerSecond: 10_000_000,
      usageBasis: 'reported',
      runKind: 'conversation',
    })
    expect(call.cost).toMatchObject({ state: 'priced', amount: 4.5, currency: 'USD' })

    const tool = one(store.records(), 'tool-call')
    // Stated on the event, so no pairing was needed for it.
    expect(tool).toMatchObject({ name: 'search', durationMs: 42, isError: false })

    // A checkpoint is a read position: it reaches the end whether or not the
    // last records produced rows.
    expect(await driver.loadCheckpoint('metrics', RUN_STREAM)).toBe(7)
    await metrics.stop()
  })

  it('keeps no content, not even from a response that carried some', async () => {
    const driver = newDriver()
    const failed: ModelResponseFailedPayload = {
      code: 'stream-broken',
      message: 'the connection went away',
      parts: [inlineText('half a sentence about a secret', ['model-output'])],
      deltaCount: 3,
    }
    await append(driver, RUN_STREAM, [
      encoded(runEvent(RUN_STARTED, 1, { runKind: 'conversation' })),
      encoded(runEvent(MODEL_REQUEST_STARTED, 2, REQUEST)),
      encoded(runEvent(MODEL_RESPONSE_FAILED, 3, failed)),
    ])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub: newHub(driver), store, prices: PRICES })
    await metrics.follow(RUN_STREAM)

    const call = one(store.records(), 'model-call')
    expect(call).toMatchObject({ outcome: 'failed', failureCode: 'stream-broken', deltaCount: 3 })
    // The provider reported nothing, so the row says so rather than guessing.
    expect(call.usageBasis).toBe('absent')
    expect(call.cost).toMatchObject({ reason: 'no-usage' })
    // Reading every field by name is what keeps `parts` out. A spread would not.
    expect(JSON.stringify(store.records())).not.toContain('secret')
    await metrics.stop()
  })
})

describe('restarting mid-run', () => {
  it('prices a response whose request it never saw, because it read back to the start', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, [
      encoded(runEvent(RUN_STARTED, 1, { runKind: 'conversation' })),
      encoded(runEvent(STEP_STARTED, 2, { stepIndex: 0 })),
      encoded(runEvent(MODEL_REQUEST_STARTED, 3, REQUEST)),
    ])

    const first = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store: new MemoryMetricsStore(),
      prices: PRICES,
    })
    await first.follow(RUN_STREAM)
    await first.stop()
    // The checkpoint now sits between the request and its answer, which is the
    // window this whole design exists for.
    expect(await driver.loadCheckpoint('metrics', RUN_STREAM)).toBe(3)

    await append(driver, RUN_STREAM, [encoded(runEvent(MODEL_RESPONSE_COMPLETED, 4, response()))])

    const store = new MemoryMetricsStore()
    const second = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store,
      prices: PRICES,
    })
    await second.follow(RUN_STREAM)

    const call = one(store.records(), 'model-call')
    // Every one of these is absent if the reader starts at the checkpoint, and
    // the row is unpriced — a failure that passes every single-process test. So
    // this asserts the values, not merely that a row exists.
    expect(call).toMatchObject({
      model: 'claude-sonnet-5',
      providerId: 'anthropic',
      latencyMs: 1,
      ttftMs: 7,
      runKind: 'conversation',
    })
    expect(call.cost).toMatchObject({ state: 'priced' })
    // Nothing below the checkpoint was written again.
    expect(store.size).toBe(1)
    await second.stop()
  })

  it('says the latency is absent rather than guessing it when the rewind is capped', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, [
      encoded(runEvent(RUN_STARTED, 1, { runKind: 'conversation' })),
      encoded(runEvent(MODEL_REQUEST_STARTED, 2, REQUEST)),
    ])
    await driver.saveCheckpoint('metrics', RUN_STREAM, 2)
    await append(driver, RUN_STREAM, [encoded(runEvent(MODEL_RESPONSE_COMPLETED, 3, response()))])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store,
      prices: PRICES,
      maxRewind: 0,
    })
    await metrics.follow(RUN_STREAM)

    const call = one(store.records(), 'model-call')
    // Absence is the designed answer, not a hole. The tokens still landed.
    expect(call.latencyMs).toBeUndefined()
    expect(call.model).toBeUndefined()
    expect(call.usage).toStrictEqual({ inputTokens: 1_000_000, outputTokens: 100_000 })
    expect(call.cost).toMatchObject({ reason: 'unknown-model' })
    await metrics.stop()
  })

  it('leaves the same rows behind when the whole stream is folded twice', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, wholeTurn())

    const store = new MemoryMetricsStore()
    const first = createMetricsProjection({ driver, hub: newHub(driver), store, prices: PRICES })
    await first.follow(RUN_STREAM)
    const before = store.totals()
    await first.stop()

    // A second reader name folds the same events from scratch, which is what a
    // rebuild does. Rows are keyed on the source event's id, so the numbers
    // come out identical rather than doubled.
    const second = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store,
      reader: 'metrics@2',
      prices: PRICES,
    })
    await second.follow(RUN_STREAM)
    expect(store.totals({ reader: 'metrics@2' })).toStrictEqual(before)
    await second.stop()
  })
})

describe('experiment totals', () => {
  const experiment = { experimentRef: 'exp_1' }
  const call: MetricsRecord = {
    id: eventId('evt_call'),
    reader: 'metrics',
    metricsVersion: METRICS_VERSION,
    tenantId: TENANT_ID,
    conversationId: CONVERSATION_ID,
    traceId: TRACE_ID,
    principal: PRINCIPAL,
    seq: 1,
    ts: 1000,
    kind: 'model-call',
    outcome: 'abandoned',
    usageBasis: 'absent',
    cost: { state: 'unpriced', reason: 'no-usage' },
  }
  const tagged = { ...call, eval: { sourceCaseRef: 'case_1', ...experiment } }
  const trial = { ...tagged, runId: RUN_ID }
  const child = { ...call, id: eventId('evt_child'), runId: CHILD_RUN_ID, parentRunId: RUN_ID }

  it('keeps a directly tagged row without a run id and follows a parent without a row', () => {
    expect(totalUp([tagged], experiment).modelCalls).toBe(1)
    expect(totalUp([tagged], { ...experiment, runId: RUN_ID }).modelCalls).toBe(0)
    expect(totalUp([child], { runId: RUN_ID }).modelCalls).toBe(1)
    expect(totalUp([child], experiment).modelCalls).toBe(0)
  })

  it.each([
    { reader: 'rebuild' },
    { tenantId: tenantId('tenant_2') },
    { conversationId: conversationId('conv_2') },
  ])('does not follow a parent link across %j', (scope) => {
    expect(totalUp([trial, { ...child, ...scope }], experiment).modelCalls).toBe(1)
    const other = { ...call, ...scope, id: eventId('evt_other'), runId: CHILD_RUN_ID }
    expect(totalUp([trial, child, other], { runId: RUN_ID }).modelCalls).toBe(2)
  })

  it('follows a child through another experiment tag without counting unrelated runs', () => {
    const other = { sourceCaseRef: 'case_2', experimentRef: 'exp_2' }
    const rows = [
      { ...call, id: eventId('evt_bottom'), runId: runId('run_bottom'), parentRunId: CHILD_RUN_ID },
      { ...child, eval: other, agent: 'notes' },
      { ...call, id: eventId('evt_other'), runId: runId('run_2'), eval: other },
      trial,
    ]
    expect(totalUp(rows, experiment)).toMatchObject({ modelCalls: 3, unmetered: 3 })
    expect(totalUp(rows, { ...experiment, agent: 'notes' }).modelCalls).toBe(1)
    expect(totalUp(rows, { ...experiment, includeSubRuns: false }).modelCalls).toBe(1)
    expect(totalUp(rows, { runId: RUN_ID, experimentRef: 'exp_2' }).modelCalls).toBe(2)
  })
})

describe('following a conversation', () => {
  it('rolls a sub-run into the conversation that caused it', async () => {
    const driver = newDriver()
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent(RUN_STATUS_CHANGED, 1, { runId: RUN_ID, status: 'running' })),
    ])
    const experimentRef = 'exp_1'
    await append(
      driver,
      RUN_STREAM,
      wholeTurn({
        runKind: 'eval',
        agent: 'weather',
        eval: { sourceCaseRef: 'case_1', experimentRef },
      }),
    )
    await append(driver, CHILD_STREAM, [
      encoded({
        ...runEvent(RUN_STARTED, 1, { runKind: 'conversation' }, CHILD_STREAM),
        parentRunId: RUN_ID,
      }),
      encoded({
        ...runEvent(MODEL_REQUEST_STARTED, 2, REQUEST, CHILD_STREAM),
        parentRunId: RUN_ID,
      }),
      encoded({
        ...runEvent(MODEL_RESPONSE_COMPLETED, 3, response(), CHILD_STREAM),
        parentRunId: RUN_ID,
      }),
    ])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({
      driver,
      hub: newHub(driver),
      store,
      prices: PRICES,
      discoveryIntervalMs: 5,
    })
    await metrics.followConversation({ tenantId: TENANT_ID, conversationId: CONVERSATION_ID })

    // A compaction's own summarization turn is a real run with its own stream,
    // linked by `parentRunId`. Its spend belongs to the run that asked for it.
    const totals = store.totals({ runId: RUN_ID })
    expect(totals).toMatchObject({
      modelCalls: 2,
      outputTokens: 200_000,
      cost: { amount: 9, currency: 'USD', priceSheetVersions: ['2026-08-01'] },
    })
    expect(store.totals({ experimentRef })).toEqual(totals)
    expect(store.totals({ experimentRef, agent: 'weather' }).modelCalls).toBe(1)
    expect(store.totals({ experimentRef, runId: CHILD_RUN_ID }).modelCalls).toBe(1)
    // And with sub-runs excluded, only the parent's own call counts.
    expect(store.totals({ runId: RUN_ID, includeSubRuns: false }).modelCalls).toBe(1)

    // The status marker restates a run-stream fact, so metering it would
    // double-count. Nothing came off the conversation stream.
    expect(store.records().some((record) => record.seq === 1 && record.kind === 'run')).toBe(false)
    await metrics.stop()
  })

  it('skips an expiry written before it named its call, and keeps folding', async () => {
    const driver = newDriver()
    const expired: ToolCallExpiredPayload = {
      name: 'ask_the_user',
      runId: RUN_ID,
      waitedMs: 90_000,
      timeoutMs: 60_000,
    }
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent(TOOL_CALL_EXPIRED, 1, expired)),
    ])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub: newHub(driver), store })
    await metrics.follow(CONVERSATION_STREAM)

    expect(store.records().filter((record) => record.kind === 'tool-call')).toStrictEqual([])
    await metrics.stop()
  })

  it('meters an expired tool call from the duration the event states', async () => {
    const driver = newDriver()
    const expired: ToolCallExpiredPayload = {
      name: 'ask_the_user',
      runId: RUN_ID,
      waitedMs: 90_000,
      timeoutMs: 60_000,
    }
    await append(driver, CONVERSATION_STREAM, [
      encoded({
        ...conversationEvent(TOOL_CALL_EXPIRED, 1, expired),
        toolCallId: toolCallId('call_9'),
      }),
    ])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub: newHub(driver), store })
    await metrics.follow(CONVERSATION_STREAM)

    const row = one(store.records(), 'tool-call')
    // Conversation-scoped, because a suspension can outlive its run — so the
    // run it belonged to comes off the payload, not the envelope. No join, and
    // no rewind needed for any of it.
    expect(row).toMatchObject({
      outcome: 'expired',
      name: 'ask_the_user',
      runId: RUN_ID,
      waitedMs: 90_000,
      timeoutMs: 60_000,
    })
    await metrics.stop()
  })
})

describe('a stream it keeps nothing from', () => {
  it('still reaches the end, so the deletion gate can open', async () => {
    const driver = newDriver()
    await append(driver, CONVERSATION_STREAM, [
      encoded(conversationEvent(RUN_STATUS_CHANGED, 1, { runId: RUN_ID, status: 'running' })),
      encoded(conversationEvent(RUN_STATUS_CHANGED, 2, { runId: RUN_ID, status: 'finished' })),
    ])

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub: newHub(driver), store })
    await metrics.follow(CONVERSATION_STREAM)

    expect(store.size).toBe(0)
    // A reader that only saved its place after writing a row would sit at 0 on
    // streams like this forever, and no conversation could ever be destroyed.
    expect(await driver.loadCheckpoint('metrics', CONVERSATION_STREAM)).toBe(2)
    await metrics.stop()
  })
})

describe('cost with no price sheet', () => {
  it('keeps every token and timing, and says why there is no figure', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, wholeTurn())

    const store = new MemoryMetricsStore()
    const metrics = createMetricsProjection({ driver, hub: newHub(driver), store })
    await metrics.follow(RUN_STREAM)

    const call = one(store.records(), 'model-call')
    expect(call.usage).toStrictEqual({ inputTokens: 1_000_000, outputTokens: 100_000 })
    expect(call.ttftMs).toBe(7)
    expect(call.cost).toStrictEqual({ state: 'unpriced', reason: 'no-price-sheet' })

    // A total that quietly dropped what it could not price would be worse than
    // no total, so it counts them instead.
    expect(store.totals()).toMatchObject({ outputTokens: 100_000, unpriced: 1 })
    expect(store.totals().cost).toBeUndefined()
    await metrics.stop()
  })
})
