/**
 * The projection end to end, over a real driver and a real hub.
 *
 * What this file is for that `fold.test.ts` is not: the parts that only exist
 * once a checkpoint does. A restart must not double a score, a run still in
 * flight when the reader stopped must still be scored in full when it finishes,
 * and following a conversation must reach the runs under it.
 */

import {
  conversationId,
  principalId,
  runId,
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
  MODEL_RESPONSE_COMPLETED,
  RUN_COMPLETED,
  RUN_STARTED,
  RUN_STATUS_CHANGED,
  STEP_COMPLETED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_REQUESTED,
  type ModelResponseCompletedPayload,
  type RunStartedPayload,
  type ToolCallCompletedPayload,
} from '../run/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createScoringProjection, DEFAULT_SCORING_READER } from './projection.js'
import type { ScoreRecord } from './record.js'
import { runCompleted, stepCount, toolFailures } from './scorers.js'
import { MemoryEvalStore } from './store.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')
const CHILD_RUN_ID = runId('run_child')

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

const SCORERS = [runCompleted, stepCount, toolFailures]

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

const RESPONSE: ModelResponseCompletedPayload = {
  stopReason: 'tool-use',
  usage: { normalized: { inputTokens: 100, outputTokens: 20 }, provider: {} },
  firstTokenAt: 1010,
  lastTokenAt: 1020,
  deltaCount: 4,
}

const TOOL_RESULT: ToolCallCompletedPayload = {
  name: 'search',
  result: inlineText('found it', ['tool-io']),
  isError: false,
  durationMs: 42,
  fulfilledBy: { kind: 'tool' },
}

/** Everything up to but not including the run's ending. */
function openRun(stream: StreamId = RUN_STREAM): LogRecord[] {
  const started: RunStartedPayload = { runKind: 'conversation' }
  return [
    encoded(runEvent(RUN_STARTED, 1, started, stream)),
    encoded({
      ...runEvent(TOOL_CALL_REQUESTED, 2, { name: 'search', arguments: {} }, stream),
      toolCallId: toolCallId('call_1'),
    }),
    encoded({
      ...runEvent(TOOL_CALL_COMPLETED, 3, TOOL_RESULT, stream),
      toolCallId: toolCallId('call_1'),
    }),
    encoded(runEvent(MODEL_RESPONSE_COMPLETED, 4, RESPONSE, stream)),
    encoded(runEvent(STEP_COMPLETED, 5, { stepIndex: 0 }, stream)),
  ]
}

function endRun(stream: StreamId = RUN_STREAM): LogRecord[] {
  return [encoded(runEvent(RUN_COMPLETED, 6, { stepCount: 1 }, stream))]
}

const open: Array<{ close: () => Promise<void> }> = []

function newDriver(): MemoryDriver {
  const driver = new MemoryDriver()
  open.push(driver)
  return driver
}

function newHub(driver: MemoryDriver): StreamHub {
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

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

describe('the scoring projection', () => {
  it('writes one row per scorer when a run ends', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, [...openRun(), ...endRun()])

    const store = new MemoryEvalStore()
    const projection = createScoringProjection({
      driver,
      hub: newHub(driver),
      store,
      scorers: SCORERS,
    })
    open.push({ close: () => projection.stop() })
    await projection.follow(RUN_STREAM)

    expect(store.size).toBe(3)
    expect(
      store
        .records()
        .map((record) => record.scorerId)
        .toSorted(),
    ).toEqual(['whorl/run-completed', 'whorl/step-count', 'whorl/tool-failures'])
    // The run ended, so the projection let go of its stream. The checkpoint is
    // what the deletion gate reads, and it stays in the driver.
    expect(await driver.loadCheckpoint(DEFAULT_SCORING_READER, RUN_STREAM)).toBe(6)
    expect(projection.position(RUN_STREAM)).toBe(0)
  })

  it('leaves one row when a crash makes it fold the ending twice', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, [...openRun(), ...endRun()])
    const store = new MemoryEvalStore()

    const first = createScoringProjection({ driver, hub: newHub(driver), store, scorers: SCORERS })
    await first.follow(RUN_STREAM)
    await first.stop()
    expect(store.size).toBe(3)

    // Rows durable, checkpoint not moved — the gap a crash lands in. The
    // restart folds the ending again, and the key has to absorb it.
    await driver.saveCheckpoint('scores', RUN_STREAM, 4)

    const second = createScoringProjection({ driver, hub: newHub(driver), store, scorers: SCORERS })
    open.push({ close: () => second.stop() })
    await second.follow(RUN_STREAM)

    expect(store.size).toBe(3)
  })

  it('scores a run in full when it ends after the reader restarted mid-flight', async () => {
    const driver = newDriver()
    await append(driver, RUN_STREAM, openRun())
    const store = new MemoryEvalStore()

    const first = createScoringProjection({
      driver,
      hub: newHub(driver),
      store,
      scorers: SCORERS,
    })
    await first.follow(RUN_STREAM)
    await first.stop()
    // Nothing scored: the run had not ended.
    expect(store.size).toBe(0)
    expect(await driver.loadCheckpoint('scores', RUN_STREAM)).toBe(5)

    await append(driver, RUN_STREAM, endRun())

    const second = createScoringProjection({
      driver,
      hub: newHub(driver),
      store,
      scorers: SCORERS,
    })
    open.push({ close: () => second.stop() })
    await second.follow(RUN_STREAM)

    // The rewind is the whole point: the step and the tool call are below the
    // second reader's checkpoint, and a summary that missed them would be wrong
    // rather than absent.
    // Two depths, so an off-by-one cannot pass this: the step is at seq 5, one
    // below the checkpoint, and the tool call is at seq 3, well below it.
    const steps = store.records().find((record) => record.scorerId === 'whorl/step-count')
    expect(steps?.outcome).toEqual({ state: 'scored', value: 1 })
    const tools = store.records().find((record) => record.scorerId === 'whorl/tool-failures')
    expect(tools?.outcome).toEqual({ state: 'scored', value: 0, passed: true })
    expect(store.size).toBe(3)
  })

  it('reaches the runs under a conversation, including sub-runs', async () => {
    const driver = newDriver()
    await append(driver, CONVERSATION_STREAM, [
      encoded(
        conversationEvent(RUN_STATUS_CHANGED, 1, { runId: RUN_ID, status: 'finished' as const }),
      ),
    ])
    await append(driver, RUN_STREAM, [...openRun(), ...endRun()])
    await append(driver, CHILD_STREAM, [
      encoded({
        ...runEvent(RUN_STARTED, 1, { runKind: 'conversation' }, CHILD_STREAM),
        parentRunId: RUN_ID,
      }),
      encoded({
        ...runEvent(RUN_COMPLETED, 2, { stepCount: 1 }, CHILD_STREAM),
        parentRunId: RUN_ID,
      }),
    ])

    const store = new MemoryEvalStore()
    const projection = createScoringProjection({
      driver,
      hub: newHub(driver),
      store,
      scorers: [runCompleted],
    })
    open.push({ close: () => projection.stop() })
    await projection.followConversation({ tenantId: TENANT_ID, conversationId: CONVERSATION_ID })

    expect(store.size).toBe(2)
    // The conversation stream holds no run, and still advances, or a deletion
    // would wait on it forever.
    expect(projection.position(CONVERSATION_STREAM)).toBe(1)

    // A sub-run scores as itself. It is left out of a summary by default,
    // because a compaction's score is not the conversation's score.
    expect(store.summarize()[0]).toMatchObject({ scorerId: 'whorl/run-completed', scored: 1 })
    expect(store.summarize({ includeSubRuns: true })[0]).toMatchObject({ scored: 2 })
  })
})

describe('summarizing', () => {
  function row(
    at: number,
    scorerId: string,
    scorerVersion: number,
    outcome: ScoreRecord['outcome'],
  ): ScoreRecord {
    return {
      id: `row_${at}`,
      reader: 'scores',
      scorerId,
      scorerVersion,
      summaryVersion: 1,
      sourceEventId: eventId(`evt_${at}`),
      seq: 6,
      ts: 1006,
      tenantId: TENANT_ID,
      conversationId: CONVERSATION_ID,
      traceId: TRACE_ID,
      runId: runId(`run_${at}`),
      principal: PRINCIPAL,
      runKind: 'conversation',
      outcome,
    }
  }

  it('groups by scorer and version, and never merges the two', async () => {
    const store = new MemoryEvalStore()
    await store.append({
      stream: RUN_STREAM,
      reader: 'scores',
      throughSeq: 6,
      records: [
        row(0, 'a', 1, { state: 'scored', value: 1, passed: true }),
        row(1, 'a', 1, { state: 'scored', value: 0, passed: false }),
        row(2, 'a', 2, { state: 'scored', value: 5 }),
        row(3, 'b', 1, { state: 'failed', message: 'threw' }),
      ],
    })

    expect(store.summarize()).toEqual([
      {
        scorerId: 'a',
        scorerVersion: 1,
        scored: 2,
        errored: 0,
        judged: 2,
        passed: 1,
        mean: 0.5,
        min: 0,
        max: 1,
      },
      {
        scorerId: 'a',
        scorerVersion: 2,
        scored: 1,
        errored: 0,
        judged: 0,
        passed: 0,
        mean: 5,
        min: 5,
        max: 5,
      },
      // A scorer that threw is counted apart from the mean. A zero there would
      // read as a run that scored badly rather than a scorer that broke.
      { scorerId: 'b', scorerVersion: 1, scored: 0, errored: 1, judged: 0, passed: 0 },
    ])
  })
})
