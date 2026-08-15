/**
 * What these stores have that the memory ones do not: the rows are still there
 * after a restart, and the checkpoint that claims them was written with them.
 *
 * So most of these tests run a real projection over a real log in a real file,
 * close everything, open it again, and look. A test that stubbed the driver
 * could not tell the interesting case — a checkpoint that survived while the
 * rows it claims did not — from a working one.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditProjection } from '@rharvey/whorl-audit'
import {
  createScoringProjection,
  DEFAULT_SCORING_READER,
  type EvalCase,
  type Scorer,
} from '@rharvey/whorl-eval'
import {
  conversationId,
  encodeEvent,
  eventId,
  nodeId,
  principalId,
  runId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
  type RunId,
  type RunScopedEvent,
} from '@rharvey/whorl-events'
import {
  StreamHub,
  type ConversationScope,
  type LogRecord,
  type StreamId,
} from '@rharvey/whorl-log'
import { createMetricsProjection, staticPriceSheet } from '@rharvey/whorl-metrics'
import {
  inlineText,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  RUN_COMPLETED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_STARTED,
  type ModelRequestStartedPayload,
  type ModelResponseCompletedPayload,
  type RunStartedPayload,
  type ToolCallCompletedPayload,
  type ToolCallStartedPayload,
} from '@rharvey/whorl-run'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteAuditStore } from './audit.js'
import { SqliteDatasetStore } from './dataset.js'
import { SqliteEvalStore } from './eval.js'
import { SqliteMetricsStore } from './metrics.js'

const TENANT_ID = tenantId('acme')
const CONVERSATION_ID = conversationId('conv_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')
const RUN_ID = runId('run_1')
const CHILD_RUN_ID = runId('run_child')
const STEP_ID = stepId('step_1')

const SCOPE: ConversationScope = { tenantId: TENANT_ID, conversationId: CONVERSATION_ID }

function runStream(id: RunId): StreamId {
  return { scope: 'run', ...SCOPE, runId: id }
}

const RUN_STREAM = runStream(RUN_ID)
const CHILD_STREAM = runStream(CHILD_RUN_ID)

const PRICES = staticPriceSheet({
  version: '2026-08-01',
  prices: { 'anthropic/claude-sonnet-5': { inputPerMillion: 3, outputPerMillion: 15 } },
})

const REQUEST: ModelRequestStartedPayload = {
  providerId: 'anthropic',
  model: 'claude-sonnet-5',
  renderedBytes: 4096,
}

const RESPONSE: ModelResponseCompletedPayload = {
  stopReason: 'end',
  usage: {
    normalized: { inputTokens: 1_000_000, outputTokens: 100_000 },
    provider: {},
  },
  firstTokenAt: 1010,
  lastTokenAt: 1020,
  deltaCount: 8,
}

const CALL_ID = toolCallId('call_1')

function event<TPayload>(
  type: string,
  seq: number,
  payload: TPayload,
  stream: StreamId = RUN_STREAM,
  parentRunId?: RunId,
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
    // Both of these live on the envelope rather than in a payload. A tool event
    // with no call id is one no reader could attribute, and `parentRunId` is
    // what rolls a sub-agent run's spend into the run that asked for it.
    ...(type.startsWith('tool.call.') ? { toolCallId: CALL_ID } : {}),
    ...(parentRunId === undefined ? {} : { parentRunId }),
    durability: 'durable',
    payload,
  }
}

function encoded(one: RunScopedEvent): LogRecord {
  return { seq: one.seq, bytes: encodeEvent(one) }
}

/**
 * One whole turn on a run stream: a run, a step, a model call, a tool call, and
 * the run closing. Enough for both projections to have something to write.
 */
function wholeTurn(
  stream: StreamId = RUN_STREAM,
  parentRunId?: RunId,
  experimentRef?: string,
): LogRecord[] {
  const started: RunStartedPayload = {
    runKind: 'conversation',
    ...(experimentRef === undefined ? {} : { eval: { sourceCaseRef: 'case_1', experimentRef } }),
  }
  const toolStarted: ToolCallStartedPayload = {
    name: 'search',
    idempotencyKey: 'key_1',
    effectful: false,
    honorsIdempotencyKey: true,
  }
  const toolCompleted: ToolCallCompletedPayload = {
    name: 'search',
    result: inlineText('found it', ['tool-io']),
    isError: false,
    durationMs: 42,
    fulfilledBy: { kind: 'tool' },
  }
  return [
    encoded(event(RUN_STARTED, 1, started, stream, parentRunId)),
    encoded(event(STEP_STARTED, 2, { stepIndex: 0 }, stream, parentRunId)),
    encoded(event(MODEL_REQUEST_STARTED, 3, REQUEST, stream, parentRunId)),
    encoded(event(MODEL_RESPONSE_COMPLETED, 4, RESPONSE, stream, parentRunId)),
    encoded(event(TOOL_CALL_STARTED, 5, toolStarted, stream, parentRunId)),
    encoded(event(TOOL_CALL_COMPLETED, 6, toolCompleted, stream, parentRunId)),
    encoded(event(STEP_COMPLETED, 7, { stepIndex: 0 }, stream, parentRunId)),
    encoded(event(RUN_COMPLETED, 8, { stepCount: 1 }, stream, parentRunId)),
  ]
}

let directory: string
let path: string
const open: Array<{ close: () => Promise<void> | void }> = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'whorl-stores-'))
  path = join(directory, 'whorl.db')
})

afterEach(async () => {
  // Newest first, so a hub stops before the driver it reads through closes.
  // oxlint-disable-next-line eslint/no-await-in-loop -- closing one at a time is the point
  for (const one of open.splice(0).toReversed()) await one.close()
  rmSync(directory, { recursive: true, force: true })
})

function newDriver(): SqliteDriver {
  const driver = new SqliteDriver({ path })
  open.push(driver)
  return driver
}

function newHub(driver: SqliteDriver): StreamHub {
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  return hub
}

async function write(
  driver: SqliteDriver,
  stream: StreamId,
  records: readonly LogRecord[],
): Promise<void> {
  const { handle } = await driver.open(stream)
  await handle.append(records)
  await handle.close()
}

/** Runs the metrics projection over `stream` once, and stops it. */
async function foldMetrics(
  driver: SqliteDriver,
  store: SqliteMetricsStore,
  stream: StreamId = RUN_STREAM,
  reader?: string,
): Promise<void> {
  const hub = newHub(driver)
  const projection = createMetricsProjection({
    driver,
    hub,
    store,
    prices: PRICES,
    ...(reader === undefined ? {} : { reader }),
  })
  await projection.follow(stream)
  await projection.stop()
}

async function foldAudit(
  driver: SqliteDriver,
  store: SqliteAuditStore,
  stream: StreamId = RUN_STREAM,
): Promise<void> {
  const hub = newHub(driver)
  const projection = createAuditProjection({ driver, hub, store })
  await projection.follow(stream)
  await projection.stop()
}

/** A scorer that says the same thing about every run it is handed. */
function alwaysScores(id: string, version: number, value: number, passed?: boolean): Scorer {
  return {
    id,
    version,
    score: () => ({ value, ...(passed === undefined ? {} : { passed }) }),
  }
}

/** Runs the scoring projection over `stream` once, and stops it. */
async function foldScores(
  driver: SqliteDriver,
  store: SqliteEvalStore,
  scorers: readonly Scorer[],
  stream: StreamId = RUN_STREAM,
): Promise<void> {
  const hub = newHub(driver)
  const projection = createScoringProjection({ driver, hub, store, scorers })
  await projection.follow(stream)
  await projection.stop()
}

/**
 * Puts the reader back at the start of `stream`.
 *
 * Scoring a run again needs this. The fold reads one record to see whether its
 * checkpoint already sits on the event that ended the run, and stops there if it
 * does, so a second pass over a finished run gets nothing without a rewind.
 */
async function rewindScores(driver: SqliteDriver, stream: StreamId = RUN_STREAM): Promise<void> {
  await driver.saveCheckpoint(DEFAULT_SCORING_READER, stream, 0)
}

describe('the metrics store', () => {
  it('writes its rows and its checkpoint together', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())

    const store = new SqliteMetricsStore(driver)
    await foldMetrics(driver, store)

    expect(store.size).toBeGreaterThan(0)
    // The projection wrote none of these: the store claims `savesCheckpoint`,
    // so this row is the one it wrote itself, in the same transaction.
    expect(await driver.loadCheckpoint('metrics', RUN_STREAM)).toBe(8)
  })

  it('still has its rows and its place after a restart', async () => {
    const first = newDriver()
    await write(first, RUN_STREAM, wholeTurn())
    const firstStore = new SqliteMetricsStore(first)
    await foldMetrics(first, firstStore)
    const before = firstStore.totals()
    await first.close()

    const second = newDriver()
    const secondStore = new SqliteMetricsStore(second)
    // A memory store here would come back empty while the checkpoint claimed
    // everything had been read. This is the case that breaks.
    expect(secondStore.totals()).toEqual(before)

    await foldMetrics(second, secondStore)
    expect(secondStore.totals()).toEqual(before)
  })

  it('leaves one row per event when the same stream is folded twice', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteMetricsStore(driver)
    await foldMetrics(driver, store)

    const size = store.size
    const totals = store.totals()

    // A rebuild in place: rewind the checkpoint and fold the whole stream over
    // the same rows. Keyed on the source event's id, so this overwrites.
    await driver.saveCheckpoint('metrics', RUN_STREAM, 0)
    await foldMetrics(driver, store)

    expect(store.size).toBe(size)
    expect(store.totals()).toEqual(totals)
  })

  it('keeps a second reader name apart from the first', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteMetricsStore(driver)

    await foldMetrics(driver, store)
    const first = store.size
    await foldMetrics(driver, store, RUN_STREAM, 'metrics-rebuild')

    expect(store.size).toBe(first * 2)
    expect(store.totals({ reader: 'metrics' })).toEqual(store.totals({ reader: 'metrics-rebuild' }))
    expect(store.totals({ reader: 'metrics' }).modelCalls).toBe(1)
  })

  it('counts a sub-run into the run above it', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    await write(driver, CHILD_STREAM, wholeTurn(CHILD_STREAM, RUN_ID))

    const store = new SqliteMetricsStore(driver)
    await foldMetrics(driver, store)
    await foldMetrics(driver, store, CHILD_STREAM)

    expect(store.totals({ runId: RUN_ID }).modelCalls).toBe(2)
    expect(store.totals({ runId: RUN_ID, includeSubRuns: false }).modelCalls).toBe(1)
  })

  it('picks up a whole history from a meter that kept nothing', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())

    // The wiring a host uses before it has anywhere durable to put rows: a store
    // that claims to save its checkpoint and saves none, so every start folds
    // from the beginning. Swapping a real store in has to find the whole
    // history still in front of it, not a checkpoint claiming it was read.
    const hub = newHub(driver)
    const volatile = createMetricsProjection({
      driver,
      hub,
      store: { append: () => Promise.resolve(), savesCheckpoint: true },
      prices: PRICES,
    })
    await volatile.follow(RUN_STREAM)
    await volatile.stop()
    expect(await driver.loadCheckpoint('metrics', RUN_STREAM)).toBe(0)

    const store = new SqliteMetricsStore(driver)
    await foldMetrics(driver, store)
    expect(store.totals().modelCalls).toBe(1)
    expect(store.totals().toolCalls).toBe(1)
    expect(store.totals().runs).toBe(1)
  })

  it('reaches a grandchild run through a child that is not in the experiment', async () => {
    const middle = runId('run_middle')
    const bottom = runId('run_bottom')
    const driver = newDriver()
    // The top and the bottom belong to the experiment; the run between them does
    // not. Narrowing on the experiment before walking the chain would drop the
    // middle run and lose the bottom one with it, which is why the query filters
    // on reader and conversation only and leaves the rest to the aggregator.
    await write(driver, RUN_STREAM, wholeTurn(RUN_STREAM, undefined, 'exp_1'))
    await write(driver, runStream(middle), wholeTurn(runStream(middle), RUN_ID))
    await write(driver, runStream(bottom), wholeTurn(runStream(bottom), middle, 'exp_1'))

    const store = new SqliteMetricsStore(driver)
    await foldMetrics(driver, store)
    await foldMetrics(driver, store, runStream(middle))
    await foldMetrics(driver, store, runStream(bottom))

    expect(store.totals({ runId: RUN_ID, experimentRef: 'exp_1' }).modelCalls).toBe(2)
  })
})

describe('the audit store', () => {
  it('keeps its trail across a restart', async () => {
    const first = newDriver()
    await write(first, RUN_STREAM, wholeTurn())
    const firstStore = new SqliteAuditStore(first)
    await foldAudit(first, firstStore)

    const trail = firstStore.records()
    expect(trail.map((one) => one.type)).toContain(TOOL_CALL_COMPLETED)
    expect(await first.loadCheckpoint('audit', RUN_STREAM)).toBe(8)
    await first.close()

    const second = newDriver()
    const secondStore = new SqliteAuditStore(second)
    expect(secondStore.records()).toEqual(trail)
  })

  it('keeps proof of content and none of it', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteAuditStore(driver)
    await foldAudit(driver, store)

    const completed = store
      .records()
      .find((one) => one.details?.kind === 'tool.call.completed')?.details
    if (completed?.kind !== 'tool.call.completed') throw new Error('no completion was recorded')
    expect(completed.result.hash).toMatch(/:/)
    expect(JSON.stringify(completed)).not.toContain('found it')
  })

  it('narrows by conversation and honours a limit', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteAuditStore(driver)
    await foldAudit(driver, store)

    expect(store.records({ conversationId: CONVERSATION_ID })).toEqual(store.records())
    expect(store.records({ conversationId: conversationId('conv_other') })).toEqual([])
    expect(store.records({ limit: 1 })).toHaveLength(1)
    expect(() => store.records({ limit: 0 })).toThrow(RangeError)
  })

  it('counts without reading, and ignores the limit while doing it', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteAuditStore(driver)
    await foldAudit(driver, store)

    const all = store.records().length
    expect(store.count()).toBe(all)
    expect(store.count({ conversationId: CONVERSATION_ID })).toBe(all)
    expect(store.count({ conversationId: conversationId('conv_other') })).toBe(0)
    // The point of the method: a caller asks how big the trail is before
    // deciding how much of it to pull back, so a limit must not change it.
    expect(store.count({ limit: 1 })).toBe(all)
    expect(store.size).toBe(all)
  })

  it('reads back in the same order whichever order the streams were folded', async () => {
    const driver = newDriver()
    const early = runStream(runId('run_a'))
    const late = runStream(runId('run_b'))
    await write(driver, early, wholeTurn(early))
    await write(driver, late, wholeTurn(late))

    // `run_b` is folded first, so its rows go in first. Read back, it still
    // sorts after `run_a` — the order is the trail's, not the fold's.
    const store = new SqliteAuditStore(driver)
    await foldAudit(driver, store, late)
    await foldAudit(driver, store, early)

    const runs = store.records().map((one) => String(one.runId))
    expect(runs).toEqual([...runs].toSorted((a, b) => a.localeCompare(b)))
    expect(store.records({ runId: runId('run_a') }).map((one) => one.seq)).toEqual(
      store
        .records({ runId: runId('run_a') })
        .map((one) => one.seq)
        .toSorted((a, b) => a - b),
    )
  })
})

describe('the eval store', () => {
  it('keeps a score and its place across a restart', async () => {
    const first = newDriver()
    await write(first, RUN_STREAM, wholeTurn())
    const firstStore = new SqliteEvalStore(first)
    await foldScores(first, firstStore, [alwaysScores('finished', 1, 1, true)])

    const scores = firstStore.records()
    const [score] = scores
    expect(score?.scorerId).toBe('finished')
    expect(score?.runId).toBe(RUN_ID)
    expect(score?.runKind).toBe('conversation')
    // The event that closed the run, and that event's own time.
    expect(score?.sourceEventId).toBe(eventId(`evt_${String(RUN_ID)}_8`))
    expect(score?.seq).toBe(8)
    expect(score?.ts).toBe(1008)
    expect(score?.outcome).toEqual({ state: 'scored', value: 1, passed: true })
    expect(await first.loadCheckpoint(DEFAULT_SCORING_READER, RUN_STREAM)).toBe(8)
    await first.close()

    const second = newDriver()
    // The reason this store exists. A memory store here comes back empty while
    // the checkpoint insists the run was already scored.
    expect(new SqliteEvalStore(second).records()).toEqual(scores)
  })

  it('holds two versions of one scorer over one run', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteEvalStore(driver)

    await foldScores(driver, store, [alwaysScores('steps', 1, 3)])
    // Same scorer, same name, new version. The version is in the key, so this
    // lands beside the old score rather than replacing it.
    await rewindScores(driver)
    await foldScores(driver, store, [alwaysScores('steps', 2, 7)])

    expect(store.records({ scorerId: 'steps' }).map((one) => one.scorerVersion)).toEqual([1, 2])
    expect(store.summarize()).toEqual([
      {
        scorerId: 'steps',
        scorerVersion: 1,
        scored: 1,
        errored: 0,
        judged: 0,
        passed: 0,
        mean: 3,
        min: 3,
        max: 3,
      },
      {
        scorerId: 'steps',
        scorerVersion: 2,
        scored: 1,
        errored: 0,
        judged: 0,
        passed: 0,
        mean: 7,
        min: 7,
        max: 7,
      },
    ])
  })

  it('leaves one row when the same run is scored again by the same scorer', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteEvalStore(driver)
    const scorers = [alwaysScores('steps', 1, 3)]

    await foldScores(driver, store, scorers)
    const summary = store.summarize()
    await rewindScores(driver)
    await foldScores(driver, store, scorers)

    expect(store.size).toBe(1)
    expect(store.summarize()).toEqual(summary)
  })

  it('writes an empty score for a scorer that threw, not a zero', async () => {
    const other = runId('run_2')
    const otherStream = runStream(other)
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    await write(driver, otherStream, wholeTurn(otherStream))

    const flaky: Scorer = {
      id: 'flaky',
      version: 1,
      score: (run) => {
        if (run.runId === other) throw new Error('scorer blew up')
        return { value: 0 }
      },
    }
    const store = new SqliteEvalStore(driver)
    await foldScores(driver, store, [flaky])
    await foldScores(driver, store, [flaky], otherStream)

    // The check that matters, and the one the JSON alone cannot make: a host
    // averaging in SQL gets 0 over one row, not 0 over two.
    const row = driver.database
      .prepare('SELECT COUNT(*) AS n, COUNT(value) AS scored, AVG(value) AS mean FROM eval_records')
      .get()
    expect(Number(row?.['n'])).toBe(2)
    expect(Number(row?.['scored'])).toBe(1)
    expect(Number(row?.['mean'])).toBe(0)

    const states = driver.database
      .prepare('SELECT state, value FROM eval_records ORDER BY run')
      .all()
    expect(states).toEqual([
      { state: 'scored', value: 0 },
      { state: 'failed', value: null },
    ])

    const [summary] = store.summarize()
    expect(summary?.scored).toBe(1)
    expect(summary?.errored).toBe(1)
    expect(summary?.mean).toBe(0)
    expect(store.records({ runId: other })[0]?.outcome).toEqual({
      state: 'failed',
      message: 'scorer blew up',
    })
  })

  it('scores a sub-run as itself and leaves it out of the summary', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    await write(driver, CHILD_STREAM, wholeTurn(CHILD_STREAM, RUN_ID))

    const store = new SqliteEvalStore(driver)
    const scorers = [alwaysScores('steps', 1, 5)]
    await foldScores(driver, store, scorers)
    await foldScores(driver, store, scorers, CHILD_STREAM)

    // Both rows are there, and the row for the sub-run says whose it is, so a
    // host can group them either way.
    expect(store.size).toBe(2)
    expect(store.records({ runId: CHILD_RUN_ID })[0]?.parentRunId).toBe(RUN_ID)
    // A sub-run's spend belongs to its parent's bill; its score does not.
    expect(store.summarize()[0]?.scored).toBe(1)
    expect(store.summarize({ includeSubRuns: true })[0]?.scored).toBe(2)
  })

  it('narrows by conversation and honours a limit', async () => {
    const driver = newDriver()
    await write(driver, RUN_STREAM, wholeTurn())
    const store = new SqliteEvalStore(driver)
    await foldScores(driver, store, [alwaysScores('a', 1, 1), alwaysScores('b', 1, 2)])

    expect(store.records({ conversationId: CONVERSATION_ID })).toEqual(store.records())
    expect(store.records({ conversationId: conversationId('conv_other') })).toEqual([])
    expect(store.records({ limit: 1 })).toHaveLength(1)
    expect(() => store.records({ limit: 0 })).toThrow(RangeError)
  })
})

describe('the dataset store', () => {
  const CASE_ID = 'case_1'
  const DATASET = 'ds_1'

  /** A case with one copied blob, which is the part JSON alone could not hold. */
  function aCase(): EvalCase {
    return {
      caseId: CASE_ID,
      datasetId: DATASET,
      tenantId: TENANT_ID,
      provenance: {
        sourceTenantId: TENANT_ID,
        sourceConversationId: CONVERSATION_ID,
        sourceRunId: RUN_ID,
        sourceEntryNodeId: nodeId('node_1'),
        capturedAt: 1000,
        capturedBy: PRINCIPAL,
      },
      basis: {
        kind: 'consent',
        assertedBy: PRINCIPAL,
        assertedAt: 1000,
        survivesSourceErasure: false,
      },
      content: {
        transcript: [{ role: 'user', parts: [inlineText('find me something')] }],
        slots: [],
        slotsChangedMidRun: false,
        fixtures: [],
        reference: { outputs: [], terminal: { type: RUN_COMPLETED, stopReasons: ['end'] } },
        blobs: [{ hash: 'sha256:abc', bytes: new Uint8Array([7, 8, 9]) }],
      },
    }
  }

  async function withDataset(driver: SqliteDriver): Promise<SqliteDatasetStore> {
    const store = new SqliteDatasetStore(driver)
    await store.createDataset({ datasetId: DATASET, tenantId: TENANT_ID, createdAt: 1 })
    return store
  }

  it('still holds its cases, and their bytes, after a restart', async () => {
    const first = await withDataset(newDriver())
    expect(await first.addCase(aCase())).toMatchObject({ ok: true, version: 2 })
    for (const one of open.splice(0).toReversed()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- closing one at a time is the point
      await one.close()
    }

    // A fresh process, the same file. This is the whole reason capture copies:
    // the log's retention is bounded and a suite's is not.
    const second = new SqliteDatasetStore(newDriver())
    const read = await second.case(CASE_ID)
    expect(read?.basis.kind).toBe('consent')
    expect(read?.content?.blobs).toStrictEqual([
      { hash: 'sha256:abc', bytes: new Uint8Array([7, 8, 9]) },
    ])
    expect(await second.members(DATASET)).toStrictEqual([CASE_ID])
    expect((await second.dataset(DATASET))?.version).toBe(2)
  })

  it("destroys a case's copies and its bytes in one step, and bumps the version", async () => {
    const driver = newDriver()
    const store = await withDataset(driver)
    await store.addCase(aCase())

    expect(await store.tombstoneCase(CASE_ID, { tombstonedAt: 50, reason: 'source-erased' })).toBe(
      true,
    )

    const after = await store.case(CASE_ID)
    expect(after?.content).toBeUndefined()
    expect(after?.provenance.sourceRunId).toBe(RUN_ID)
    expect(driver.database.prepare('SELECT count(*) AS n FROM dataset_blobs').get()?.['n']).toBe(0)
    expect(await store.members(DATASET)).toStrictEqual([])
    // Version 2 is what a score written then ran over, and it still names the case.
    expect(await store.members(DATASET, 2)).toStrictEqual([CASE_ID])
    expect((await store.dataset(DATASET))?.version).toBe(3)
  })

  it('finds the cases copied from one conversation without opening any of them', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())

    const found = await store.casesFromSource(TENANT_ID, CONVERSATION_ID)
    expect(found.map((one) => one.caseId)).toStrictEqual([CASE_ID])
    expect(await store.casesFromSource(TENANT_ID, conversationId('conv_other'))).toStrictEqual([])
  })

  it('names the conversations it still holds copies from, and stops once they are gone', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())
    await store.addCase({
      ...aCase(),
      caseId: 'case_2',
      provenance: {
        ...aCase().provenance,
        sourceConversationId: conversationId('conv_other'),
        sourceEntryNodeId: nodeId('node_2'),
      },
    })

    expect((await store.sources(TENANT_ID)).toSorted()).toStrictEqual(
      [CONVERSATION_ID, conversationId('conv_other')].toSorted(),
    )
    expect(await store.sources(tenantId('tenant_other'))).toStrictEqual([])

    // A case with no copies left has nothing an erasure could reach, so the
    // sweep's work shrinks rather than growing without end.
    await store.tombstoneCase(CASE_ID, { tombstonedAt: 50, reason: 'source-erased' })
    expect(await store.sources(TENANT_ID)).toStrictEqual([conversationId('conv_other')])
  })

  it('keeps the first date an erasure was seen on, however often it is told again', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())

    expect(await store.recordSourceErased(CASE_ID, 40)).toBe(true)
    expect(await store.recordSourceErased(CASE_ID, 90)).toBe(true)

    // A sweep that runs every hour must not push the date forward every hour.
    expect((await store.case(CASE_ID))?.sourceErasedAt).toBe(40)
  })

  it('gives two captures that land together a version each', async () => {
    const store = await withDataset(newDriver())
    const other: EvalCase = {
      ...aCase(),
      caseId: 'case_2',
      provenance: { ...aCase().provenance, sourceEntryNodeId: nodeId('node_2') },
    }

    const [first, second] = await Promise.all([store.addCase(aCase()), store.addCase(other)])

    // Two cases joined, so two membership changes, so two versions. Reading the
    // version outside the transaction and writing it inside would have both of
    // these claim version 2, and a score naming version 2 would then claim a
    // membership no run ever saw.
    expect([first, second]).toMatchObject([{ ok: true }, { ok: true }])
    expect((await store.dataset(DATASET))?.version).toBe(3)
    expect(await store.members(DATASET, 2)).toStrictEqual([CASE_ID])
    expect((await store.members(DATASET, 3)).toSorted()).toStrictEqual(
      ['case_2', CASE_ID].toSorted(),
    )
  })

  it('lets only one of two sweeps tombstone the same case', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())

    // Two sweeps over one tenant: the background one, and the one a host kicked
    // off the moment it marked the conversation.
    const [first, second] = await Promise.all([
      store.tombstoneCase(CASE_ID, { tombstonedAt: 50, reason: 'source-erased' }),
      store.tombstoneCase(CASE_ID, { tombstonedAt: 51, reason: 'source-erased' }),
    ])

    // One case left the dataset once. Both answering true is how a sweep would
    // report the same case tombstoned twice, and both bumping is how a version
    // appears that nothing ever changed at.
    expect([first, second].filter(Boolean)).toHaveLength(1)
    expect((await store.dataset(DATASET))?.version).toBe(3)
    expect((await store.case(CASE_ID))?.content).toBeUndefined()
  })

  it('keeps the erasure date a tombstone landing beside it would have written over', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())

    await Promise.all([
      store.recordSourceErased(CASE_ID, 40),
      store.tombstoneCase(CASE_ID, { tombstonedAt: 50, reason: 'source-erased' }),
    ])

    const after = await store.case(CASE_ID)
    // The copies are gone, and the row still says when the source went. Reading
    // a whole case outside a transaction and writing it whole back inside loses
    // whichever of these two wrote first — and that date is the only thing
    // separating a case erased with its source from one that never had one.
    expect(after?.content).toBeUndefined()
    expect(after?.tombstone?.reason).toBe('source-erased')
    expect(after?.sourceErasedAt).toBe(40)
  })

  it('refuses a dataset id another tenant already has', async () => {
    const store = await withDataset(newDriver())

    await expect(
      store.createDataset({ datasetId: DATASET, tenantId: tenantId('tenant_other'), createdAt: 2 }),
    ).rejects.toThrow(/another tenant/)
    expect((await store.dataset(DATASET))?.tenantId).toBe(TENANT_ID)
  })

  it('refuses a second capture of the same exchange rather than churning the version', async () => {
    const store = await withDataset(newDriver())
    await store.addCase(aCase())

    const retry = await store.addCase({ ...aCase(), caseId: 'case_retry' })
    expect(retry).toMatchObject({ ok: false, reason: 'duplicate' })
    expect((await store.dataset(DATASET))?.version).toBe(2)
  })
})

describe('a database these stores should refuse', () => {
  it('is one whose driver schema is a version this package has not seen', () => {
    const driver = newDriver()
    // What a driver bump looks like from here. These stores write the driver's
    // own `checkpoints` and `meta` rows, so a shape they were never checked
    // against is refused rather than guessed at.
    driver.database.exec('PRAGMA user_version = 99')

    expect(() => new SqliteMetricsStore(driver)).toThrow(/only been checked against/)
  })

  it('is one whose projection tables came from another version', () => {
    const driver = newDriver()
    // Creates the tables and stamps this build's version, which the next line
    // then moves out from under the second store.
    expect(new SqliteMetricsStore(driver).size).toBe(0)
    driver.database.prepare('UPDATE projection_meta SET version = 99 WHERE id = 1').run()

    expect(() => new SqliteAuditStore(driver)).toThrow(/version 99/)
  })
})
