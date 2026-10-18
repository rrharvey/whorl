/**
 * Divergence taint, over a real recording and a real replay of it.
 *
 * The point of every test here is that taint is read off two logs after both
 * are written. Nothing arranges for taint to happen — the configuration
 * changes, and what the two runs did is what gets read.
 */

import { conversationId, type DurableEvent, type RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { MemoryDriver } from '@rrharvey/whorl-memory'
import { readStream, TOOL_CALL_COMPLETED, type ToolCallCompletedPayload } from '@rrharvey/whorl-run'
import type { ToolDeclaration, ToolEvalSpec } from '@rrharvey/whorl-tools'
import { beforeEach, describe, expect, it } from 'vitest'
import { replayRun, type ReplayResult, type RunAddress } from './replay.js'
import {
  CONTEXT,
  countingTools,
  jsonRenderer,
  NOW,
  PAY,
  recordRun,
  REPLAY_SCOPE,
  SAMPLING,
  scriptedModel,
  SEARCH,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  TENANT,
  type ScriptedStep,
} from './replay.test-support.js'
import { TAINT_VERSION, taintOf } from './taint.js'

/** The recording: two searches and an answer, so there are three steps to compare. */
const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'again', toolCalls: [{ id: 'call_2', name: 'search', args: { query: 'spiral' } }] },
  { text: 'two hits' },
]

/** The same trajectory with a different first search, which nothing recorded answers. */
const MISSED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'nowhere' } }] },
  { text: 'again', toolCalls: [{ id: 'call_2', name: 'search', args: { query: 'spiral' } }] },
  { text: 'two hits' },
]

let driver: StorageDriver

beforeEach(() => {
  driver = new MemoryDriver()
})

interface ReplayOptions {
  readonly into?: ConversationScope
  readonly specs?: ReadonlyMap<string, ToolEvalSpec>
  /** What the replay offers the model. Defaults to both tools, as the recording did. */
  readonly tools?: readonly ToolDeclaration[]
}

async function replay(
  source: RunId,
  script: readonly ScriptedStep[],
  options: ReplayOptions = {},
): Promise<ReplayResult> {
  return replayRun({
    driver,
    source: { scope: SOURCE_SCOPE, runId: source },
    into: options.into ?? REPLAY_SCOPE,
    secretHashKey: SECRET_HASH_KEY,
    context: CONTEXT,
    renderer: jsonRenderer,
    adapter: scriptedModel(script),
    model: 'fake-1',
    sampling: SAMPLING,
    assembly: { budgetLimit: 100_000, tools: options.tools ?? [SEARCH, PAY] },
    now: NOW,
    ...(options.specs === undefined ? {} : { specs: options.specs }),
  })
}

const marks = (steps: readonly { readonly tainted: boolean }[]): boolean[] =>
  steps.map((step) => step.tainted)

describe('a replay that repeats its recording', () => {
  it('carries no taint at all', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const outcome = await replay(recorded.runId, SEARCHED)

    const taint = await taintOf(driver, outcome.replay, outcome.source)

    expect(taint.version).toBe(TAINT_VERSION)
    expect(taint.replayRunId).toBe(outcome.replay.runId)
    expect(taint.sourceRunId).toBe(recorded.runId)
    expect(taint.tainted).toBe(false)
    expect(taint.firstTaintedStep).toBeUndefined()
    expect(taint.steps).toStrictEqual([
      { stepIndex: 0, tainted: false, causes: [] },
      { stepIndex: 1, tainted: false, causes: [] },
      { stepIndex: 2, tainted: false, causes: [] },
    ])
  })
})

describe('a replay under a changed configuration', () => {
  it('marks the first step that departed, and every step after it', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const diverged: readonly ScriptedStep[] = [
      { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
      {
        text: 'a different thought',
        toolCalls: [{ id: 'call_2', name: 'search', args: { query: 'elsewhere' } }],
      },
      { text: 'nothing then' },
    ]

    const outcome = await replay(recorded.runId, diverged)
    const taint = await taintOf(driver, outcome.replay, outcome.source)

    expect(taint.firstTaintedStep).toBe(1)
    expect(marks(taint.steps)).toStrictEqual([false, true, true])
    // Step 1 said something else and asked for a call nothing recorded answers.
    expect(taint.steps[1]?.causes).toStrictEqual(['fixture', 'message'])
    // Step 2 only said something else, and carries the mark either way.
    expect(taint.steps[2]?.causes).toStrictEqual(['message'])
  })

  it('marks a step whose only departure is a stand-in result', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'stub',
      stubResult: { content: 'two hits' },
    }

    const outcome = await replay(recorded.runId, MISSED, { specs: new Map([['search', spec]]) })
    const taint = await taintOf(driver, outcome.replay, outcome.source)

    // The model said exactly what the recording says at every step, so the
    // message half is quiet. The stand-in is the whole of the departure.
    expect(taint.tainted).toBe(true)
    expect(taint.firstTaintedStep).toBe(0)
    expect(taint.steps[0]?.causes).toStrictEqual(['fixture'])
    expect(marks(taint.steps)).toStrictEqual([true, true, true])
  })

  it('marks a step where the framework refused a call the recording ran', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)

    // The counterfactual is "does it do better without the search tool". The
    // model asks for it anyway and is refused, which no fixture and no message
    // hash would show: the model said the same words it said in the recording.
    const outcome = await replay(recorded.runId, SEARCHED, { tools: [PAY] })
    const taint = await taintOf(driver, outcome.replay, outcome.source)

    expect(taint.firstTaintedStep).toBe(0)
    expect(taint.steps[0]?.causes).toStrictEqual(['denial'])
    expect(marks(taint.steps)).toStrictEqual([true, true, true])
  })

  it('leaves an identity-tier match alone, since the tool says it is the same call', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const spec: ToolEvalSpec = {
      identityFields: ['query'],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'fail',
    }
    // The same query with one more argument: too different for exact, and the
    // same call as far as the tool is concerned.
    const wider: readonly ScriptedStep[] = [
      {
        text: 'looking',
        toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl', limit: 5 } }],
      },
      ...SEARCHED.slice(1),
    ]

    const outcome = await replay(recorded.runId, wider, { specs: new Map([['search', spec]]) })
    const taint = await taintOf(driver, outcome.replay, outcome.source)

    const completed = (await events(outcome.replay)).find(
      (event) => event.type === TOOL_CALL_COMPLETED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as ToolCallCompletedPayload
    expect(payload.fulfilledBy.fixture?.matchTier).toBe('identity')
    expect(taint.tainted).toBe(false)
  })

  it('marks a step whose call missed and failed', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)

    const outcome = await replay(recorded.runId, MISSED)
    const taint = await taintOf(driver, outcome.replay, outcome.source)

    expect(taint.firstTaintedStep).toBe(0)
    expect(taint.steps[0]?.causes).toStrictEqual(['fixture'])
    // The later steps match the recording again, and the mark stays anyway.
    expect(taint.steps[1]?.causes).toStrictEqual([])
    expect(marks(taint.steps)).toStrictEqual([true, true, true])
  })
})

describe('taint is reporting and nothing else', () => {
  it('changes neither the number of steps nor the terminal event', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const clean = await replay(recorded.runId, SEARCHED)
    const dirty = await replay(recorded.runId, MISSED, {
      into: { tenantId: TENANT, conversationId: conversationId('conv_replay_2') },
    })

    expect((await taintOf(driver, clean.replay, clean.source)).firstTaintedStep).toBeUndefined()
    expect((await taintOf(driver, dirty.replay, dirty.source)).firstTaintedStep).toBe(0)

    const cleanEvents = await events(clean.replay)
    const dirtyEvents = await events(dirty.replay)
    expect(stepCount(dirtyEvents)).toBe(stepCount(cleanEvents))
    expect(dirtyEvents.at(-1)?.type).toBe(cleanEvents.at(-1)?.type)
    expect(dirtyEvents.at(-1)?.type).toBe('run.completed')
  })

  it('reads and nothing else, so a driver that refuses every write still answers', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const outcome = await replay(recorded.runId, SEARCHED)

    const taint = await taintOf(readOnly(driver), outcome.replay, outcome.source)

    expect(taint.steps).toHaveLength(3)
    expect(taint.firstTaintedStep).toBeUndefined()
  })
})

async function events(address: RunAddress): Promise<readonly DurableEvent[]> {
  return readStream(driver, {
    scope: 'run',
    tenantId: address.scope.tenantId,
    conversationId: address.scope.conversationId,
    runId: address.runId,
  })
}

/** How many steps a run started. */
function stepCount(all: readonly { readonly type: string }[]): number {
  return all.filter((event) => event.type === 'step.started').length
}

const refuse = (what: string) => () => Promise.reject(new Error(`a comparison ${what}`))

/** Reads pass through; every method that could write refuses. */
function readOnly(store: StorageDriver): StorageDriver {
  return {
    read: (stream, fromSeq, limit) => store.read(stream, fromSeq, limit),
    readBlob: (scope, uri) => store.readBlob(scope, uri),
    listStreams: (scope) => store.listStreams(scope),
    listConversations: refuse('lists no conversations'),
    listTenants: refuse('lists no tenants'),
    loadCheckpoint: refuse('loads no checkpoint'),
    listCheckpoints: refuse('lists no checkpoints'),
    open: refuse('opens no stream'),
    saveCheckpoint: refuse('saves no checkpoint'),
    putBlob: refuse('writes no blob'),
    destroyConversation: refuse('destroys nothing'),
    close: refuse('closes nothing'),
  }
}
