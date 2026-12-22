import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { destroyMarkedConversation, openConversation } from '../conversation/index.js'
import { conversationId as toConversationId, type ConversationId } from '../events/index.js'
import {
  StreamHub,
  type ConversationScope,
  type ReaderRegister,
  type StorageDriver,
  type StreamId,
} from '../log/index.js'
import { checkDeletionGate, streamTail } from '../log/gate.js'
import { MemoryDriver } from '../memory/index.js'
import { readStream } from '../run/index.js'
import type { CaseId, EvalCase, RetentionBasis } from './case.js'
import { captureCase } from './capture.js'
import { MemoryDatasetStore } from './dataset-store.js'
import { sweepErasedSources, type ErasureSweep } from './erasure.js'
import { createScoringProjection } from './projection.js'
import { replayCase } from './replay-case.js'
import { ReplayError } from './replay.js'
import { runCompleted, stepCount } from './scorers.js'
import { MemoryEvalStore } from './store.js'
import {
  BASIS,
  CONTEXT,
  countingTools,
  DATASET_ID,
  explodingTools,
  jsonRenderer,
  newDataset,
  NOW,
  recordRun,
  recordSlotRun,
  REPLAY_SCOPE,
  MODEL_SETTINGS,
  scriptedModel,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  SURVIVING_BASIS,
  TENANT,
  TICKET_SLOT,
  type ScriptedStep,
} from './replay.test-support.js'

/** The recording every test here captures: the model searches, then answers. */
const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'two hits' },
]

/** A second conversation in the same tenant, so a sweep has something it must not touch. */
const OTHER_SCOPE: ConversationScope = {
  tenantId: TENANT,
  conversationId: toConversationId('conv_other'),
}

const MARKED_AT = NOW()

let driver: StorageDriver
let store: MemoryDatasetStore
const open: { close(): void }[] = []

beforeEach(async () => {
  driver = new MemoryDriver()
  store = new MemoryDatasetStore()
  await newDataset(store)
})

afterEach(() => {
  for (const one of open.splice(0)) one.close()
})

function conversationStream(scope: ConversationScope): StreamId {
  return {
    scope: 'conversation',
    tenantId: scope.tenantId,
    conversationId: scope.conversationId,
  }
}

/** Records a run in `scope` and promotes it into the dataset. */
async function captured(
  scope: ConversationScope = SOURCE_SCOPE,
  basis: RetentionBasis = BASIS,
): Promise<EvalCase> {
  const { registry } = countingTools()
  const recorded = await recordRun(driver, SEARCHED, registry, { scope })
  expect(recorded.status).toBe('completed')

  const outcome = await captureCase({
    driver,
    store,
    datasetId: DATASET_ID,
    source: { scope, runId: recorded.runId },
    basis,
    capturedBy: CONTEXT.principal,
    now: NOW,
  })
  if (!outcome.ok) throw new Error(`the test could not capture its case: ${outcome.code}`)
  return outcome.case
}

/** Deletion's first phase: the conversation is closed and its bytes are all still here. */
async function markDeleted(scope: ConversationScope = SOURCE_SCOPE): Promise<void> {
  const conversation = await openConversation(driver, scope, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => MARKED_AT,
  })
  const marked = await conversation.markDeleted({ ...CONTEXT, reason: 'user-request' })
  await conversation.close()
  expect(marked.ok).toBe(true)
}

/**
 * A reader that has folded every stream of a conversation to the end — the kind
 * of reader a deletion legitimately waits for, and which is caught up here so
 * the gate turns on nothing but this.
 */
async function caughtUpReader(scope: ConversationScope, reader: string): Promise<ReaderRegister> {
  for (const stream of await driver.listStreams(scope)) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    await driver.saveCheckpoint(reader, stream, await streamTail(driver, stream))
  }
  return [{ reader }]
}

/** The sweep, over every source the store still holds copies from. */
function sweep(sources?: readonly ConversationId[]): Promise<ErasureSweep> {
  return sweepErasedSources({
    driver,
    store,
    tenantId: TENANT,
    ...(sources === undefined ? {} : { sources }),
    now: NOW,
  })
}

async function read(caseId: CaseId): Promise<EvalCase> {
  const found = await store.case(caseId)
  if (found === undefined) throw new Error(`the test lost case ${caseId}`)
  return found
}

describe('a deletion mark reaching the dataset', () => {
  it('finds a marked source while its bytes are still there', async () => {
    const one = await captured()
    await markDeleted()

    const swept = await sweep()

    expect(swept.checked).toStrictEqual([SOURCE_SCOPE.conversationId])
    expect(swept.erased).toStrictEqual([
      { conversationId: SOURCE_SCOPE.conversationId, state: 'marked', erasedAt: MARKED_AT },
    ])
    // Phase one: the mark is written and nothing has been destroyed yet. The
    // dataset acted on the mark, not on the bytes going.
    expect((await readStream(driver, conversationStream(SOURCE_SCOPE))).length).toBeGreaterThan(0)
    expect((await read(one.caseId)).sourceErasedAt).toBe(MARKED_AT)
  })

  it('says nothing about a source that is still live', async () => {
    const one = await captured()

    const swept = await sweep()

    expect(swept.checked).toStrictEqual([SOURCE_SCOPE.conversationId])
    expect(swept.erased).toStrictEqual([])
    expect(swept.cases).toStrictEqual([])
    expect((await read(one.caseId)).sourceErasedAt).toBeUndefined()
    expect((await read(one.caseId)).content).toBeDefined()
  })

  it('asks the log rather than keeping a position in it', async () => {
    const one = await captured()
    await markDeleted()
    await sweep()
    expect((await read(one.caseId)).tombstone).toBeDefined()

    // The exact reason a dataset cannot pin the deletion watermark: capture and
    // the sweep both read and neither saves a checkpoint, so the store has no
    // read position anywhere in the driver. The gate waits on names in a
    // register and measures them by their checkpoints, and this store has
    // neither — there is no name a host could add and nothing for it to be
    // behind on.
    for (const stream of await driver.listStreams(SOURCE_SCOPE)) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      expect(await driver.listCheckpoints(stream)).toStrictEqual([])
    }
  })

  it('takes a source it is handed, for a host that has just marked one', async () => {
    const one = await captured()
    const other = await captured(OTHER_SCOPE)
    await markDeleted()
    await markDeleted(OTHER_SCOPE)

    const swept = await sweep([SOURCE_SCOPE.conversationId])

    // Only the one named was read. The shortcut is a way to act on a mark now,
    // never a way to find the marks nobody remembered.
    expect(swept.checked).toStrictEqual([SOURCE_SCOPE.conversationId])
    expect((await read(one.caseId)).tombstone).toBeDefined()
    expect((await read(other.caseId)).tombstone).toBeUndefined()
  })
})

describe('propagation to the cases copied from the deleted content', () => {
  it('reaches every case copied from that conversation', async () => {
    const first = await captured()
    const second = await captured()
    expect(first.caseId).not.toBe(second.caseId)
    await markDeleted()

    const swept = await sweep()

    expect(swept.cases.map((one) => one.caseId).toSorted()).toStrictEqual(
      [first.caseId, second.caseId].toSorted(),
    )
    for (const id of [first.caseId, second.caseId]) {
      // oxlint-disable-next-line eslint/no-await-in-loop
      expect((await read(id)).sourceErasedAt).toBe(MARKED_AT)
    }
  })

  it('leaves a case copied from another conversation alone', async () => {
    const deleted = await captured()
    const kept = await captured(OTHER_SCOPE)
    await markDeleted()

    const swept = await sweep()

    expect(swept.erased.map((one) => one.conversationId)).toStrictEqual([
      SOURCE_SCOPE.conversationId,
    ])
    expect(swept.cases.map((one) => one.caseId)).toStrictEqual([deleted.caseId])

    const untouched = await read(kept.caseId)
    expect(untouched.sourceErasedAt).toBeUndefined()
    expect(untouched.tombstone).toBeUndefined()
    expect(untouched.content?.transcript.length).toBeGreaterThan(0)
    expect(await store.members(DATASET_ID)).toContain(kept.caseId)
  })

  it('stops asking about a conversation once its cases are gone', async () => {
    const one = await captured()
    expect(await store.sources(TENANT)).toStrictEqual([SOURCE_SCOPE.conversationId])
    await markDeleted()
    await sweep()

    expect((await read(one.caseId)).tombstone).toBeDefined()
    // The work a sweep does shrinks as erasure works through it: a case with no
    // copies left has nothing an erasure could reach.
    expect(await store.sources(TENANT)).toStrictEqual([])
    expect((await sweep()).checked).toStrictEqual([])
  })
})

describe('what a tombstone keeps and what it destroys', () => {
  it('destroys the copies of a case whose basis does not survive', async () => {
    const one = await captured()
    expect(one.content?.transcript.length).toBeGreaterThan(0)
    await markDeleted()

    const swept = await sweep()
    expect(swept.cases).toStrictEqual([
      {
        caseId: one.caseId,
        datasetId: DATASET_ID,
        conversationId: SOURCE_SCOPE.conversationId,
        outcome: 'tombstoned',
      },
    ])

    const after = await read(one.caseId)
    expect(after.content).toBeUndefined()
    expect(after.tombstone).toStrictEqual({ tombstonedAt: NOW(), reason: 'source-erased' })
    // The row and everything on it that is not a copy of somebody's content.
    expect(after.caseId).toBe(one.caseId)
    expect(after.provenance).toStrictEqual(one.provenance)
    expect(after.basis).toStrictEqual(BASIS)
    expect(after.sourceErasedAt).toBe(MARKED_AT)
  })

  it('keeps a case whose basis outlives the erasure, and records that it happened', async () => {
    const one = await captured(SOURCE_SCOPE, SURVIVING_BASIS)
    const before = await store.dataset(DATASET_ID)
    await markDeleted()

    const swept = await sweep()

    expect(swept.cases.map((each) => each.outcome)).toStrictEqual(['kept'])
    const after = await read(one.caseId)
    expect(after.tombstone).toBeUndefined()
    expect(after.content?.transcript.length).toBeGreaterThan(0)
    // The one thing that separates a case kept under a surviving basis from a
    // case whose source was never erased at all.
    expect(after.sourceErasedAt).toBe(MARKED_AT)
    expect(await store.members(DATASET_ID)).toContain(one.caseId)
    // Nothing left the dataset, so nothing moved.
    expect((await store.dataset(DATASET_ID))?.version).toBe(before?.version)
  })

  it('leaves the scores of a tombstoned case exactly where they were', async () => {
    const { registry } = countingTools()
    const recorded = await recordSlotRun(driver, SEARCHED, { tools: registry })
    const captureOutcome = await captureCase({
      driver,
      store,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!captureOutcome.ok) throw new Error(captureOutcome.code)
    const caseId = captureOutcome.case.caseId

    const replayed = await replayCase({
      driver,
      store,
      caseId,
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(SEARCHED),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      slots: { declarations: [TICKET_SLOT] },
      tools: explodingTools().registry,
      now: NOW,
    })
    expect(replayed.result.status).toBe('completed')

    const scores = new MemoryEvalStore()
    const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
    open.push({ close: () => hub.close() })
    const projection = createScoringProjection({
      driver,
      hub,
      store: scores,
      scorers: [runCompleted, stepCount],
    })
    open.push({ close: () => void projection.stop() })
    await projection.follow({
      scope: 'run',
      tenantId: TENANT,
      conversationId: REPLAY_SCOPE.conversationId,
      runId: replayed.result.runId,
    })
    await projection.stop()

    // Every row names the case it ran, off the replay's own `run.started`.
    expect(scores.size).toBeGreaterThan(0)
    expect(scores.records().every((row) => row.caseRef === caseId)).toBe(true)
    const before = scores.summarize()

    await markDeleted()
    await sweep()
    expect((await read(caseId)).tombstone).toBeDefined()

    // A score is not a copy of anyone's content, and dropping one would rewrite
    // a measurement that already ran. The rows live in a store a tombstone does
    // not reach, and they still name the case.
    expect(scores.size).toBeGreaterThan(0)
    expect(scores.records().every((row) => row.caseRef === caseId)).toBe(true)
    expect(scores.summarize()).toStrictEqual(before)
  })

  it('answers a reader of a tombstoned case instead of crashing on it', async () => {
    const one = await captured()
    await markDeleted()
    await sweep()

    // The row is still readable, and says what happened to it. There is no
    // half-read case: everything erasable sat under `content`, which is absent.
    const after = await read(one.caseId)
    expect(after.content).toBeUndefined()
    expect(after.tombstone?.reason).toBe('source-erased')
    expect(after.basis.kind).toBe(BASIS.kind)

    // And something asking to run it is told why it cannot be, by name.
    await expect(
      replayCase({
        driver,
        store,
        caseId: one.caseId,
        into: REPLAY_SCOPE,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        renderer: jsonRenderer,
        adapter: scriptedModel(SEARCHED),
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        now: NOW,
      }),
    ).rejects.toThrow(ReplayError)
  })
})

describe('the dataset version', () => {
  it('goes up when a case is tombstoned, and the old membership still reads', async () => {
    const one = await captured()
    const two = await captured(OTHER_SCOPE)
    const before = await store.dataset(DATASET_ID)
    const beforeVersion = before?.version ?? 0
    expect((await store.members(DATASET_ID)).toSorted()).toStrictEqual(
      [one.caseId, two.caseId].toSorted(),
    )

    await markDeleted()
    await sweep()

    const after = await store.dataset(DATASET_ID)
    expect(after?.version).toBe(beforeVersion + 1)
    // The membership a score already ran over is still answerable, which is the
    // reason the version moves at all.
    expect(await store.members(DATASET_ID)).toStrictEqual([two.caseId])
    expect((await store.members(DATASET_ID, beforeVersion)).toSorted()).toStrictEqual(
      [one.caseId, two.caseId].toSorted(),
    )
  })

  it('moves once however often the sweep runs', async () => {
    const one = await captured()
    await markDeleted()

    await sweep()
    const once = await store.dataset(DATASET_ID)
    const first = await read(one.caseId)

    await sweep()
    await sweep()

    expect((await store.dataset(DATASET_ID))?.version).toBe(once?.version)
    // The date is when the erasure was first seen, so running again cannot move
    // it forward.
    expect((await read(one.caseId)).sourceErasedAt).toBe(first.sourceErasedAt)
  })
})

describe('a dataset never holds up an erasure', () => {
  it('lets a source be destroyed while the store is still holding the copies', async () => {
    const one = await captured()
    await markDeleted()

    // A real reader that destruction does wait for, and that has caught up. The
    // gate is open, and the dataset store — which has never swept and still has
    // every byte it copied — is not among the reasons it could be shut.
    const register = await caughtUpReader(SOURCE_SCOPE, 'audit')
    const gate = await checkDeletionGate(driver, register, SOURCE_SCOPE)
    expect(gate.open).toBe(true)
    expect(gate.behind).toStrictEqual([])
    expect((await read(one.caseId)).content?.transcript.length).toBeGreaterThan(0)

    const destroyed = await destroyMarkedConversation({ driver, register, scope: SOURCE_SCOPE })

    expect(destroyed).toStrictEqual({ destroyed: true })
    expect(await driver.listStreams(SOURCE_SCOPE)).toStrictEqual([])
  })

  it('still tombstones a source that was destroyed before it ever looked', async () => {
    const one = await captured()
    await markDeleted()
    const register = await caughtUpReader(SOURCE_SCOPE, 'audit')
    expect(
      await destroyMarkedConversation({ driver, register, scope: SOURCE_SCOPE }),
    ).toStrictEqual({ destroyed: true })

    // No mark is left to be told about — the records carrying it were destroyed
    // with everything else. The empty stream is the answer, and the case is the
    // proof it was not always empty.
    const swept = await sweep()

    expect(swept.erased).toStrictEqual([
      { conversationId: SOURCE_SCOPE.conversationId, state: 'destroyed', erasedAt: NOW() },
    ])
    const after = await read(one.caseId)
    expect(after.content).toBeUndefined()
    expect(after.tombstone?.reason).toBe('source-erased')
    expect(after.sourceErasedAt).toBe(NOW())
  })

  it('finishes a case whose erasure was recorded and never acted on', async () => {
    const one = await captured()
    await markDeleted()
    // The gap a crash lands in: the date is durable and the copies are not gone.
    await store.recordSourceErased(one.caseId, MARKED_AT)
    expect((await read(one.caseId)).content).toBeDefined()

    const swept = await sweep()

    expect(swept.cases.map((each) => each.outcome)).toStrictEqual(['tombstoned'])
    expect((await read(one.caseId)).content).toBeUndefined()
    expect((await read(one.caseId)).sourceErasedAt).toBe(MARKED_AT)
  })
})
