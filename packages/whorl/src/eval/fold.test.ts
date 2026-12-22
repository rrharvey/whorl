/**
 * The summary and the scorers, against handcrafted events. No driver and no
 * hub — this is about what a run comes out looking like, and about a scorer
 * that misbehaves not taking the reader with it.
 */

import {
  conversationId,
  nodeId,
  principalId,
  runId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
} from '../events/index.js'
import { eventId } from '../events/ids.js'
import type { StorageDriver, StreamId } from '../log/index.js'
import type { StreamStart } from '../log/projection.js'
import { systemPromptHash } from '../run/default.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type ContextAssembledPayload,
} from '../run/index.js'
import { describe, expect, it } from 'vitest'
import { createScoringFold } from './fold.js'
import type { ScoreRecord } from './record.js'
import type { RecipeSummary, RunSummary, Scorer } from './scorer.js'
import {
  contextDeviations,
  DEFAULT_SCORERS,
  recipeMatches,
  runCompleted,
  stepCount,
  tokensUsed,
  toolCalled,
  toolFailures,
  toolSucceeded,
} from './scorers.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const RUN_ID = runId('run_1')
const CALL_ID = toolCallId('call_1')

const RUN_STREAM = {
  scope: 'run',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
  runId: RUN_ID,
} as const satisfies StreamId

/** Every method refuses, which is the assertion that a path touches none of them. */
const UNUSED_DRIVER: StorageDriver = {
  read: () => Promise.reject(new Error('this fold reads nothing')),
  open: () => Promise.reject(new Error('a fold never opens a stream')),
  listStreams: () => Promise.resolve([]),
  listConversations: () => Promise.resolve([]),
  listTenants: () => Promise.resolve([]),
  loadCheckpoint: () => Promise.resolve(0),
  saveCheckpoint: () => Promise.resolve(),
  listCheckpoints: () => Promise.resolve([]),
  putBlob: () => Promise.reject(new Error('this fake stores no blobs')),
  readBlob: () => Promise.resolve(undefined),
  destroyConversation: () => Promise.resolve(),
  close: () => Promise.resolve(),
}

function start(overrides: Partial<StreamStart> = {}): StreamStart {
  return {
    stream: RUN_STREAM,
    checkpointSeq: 0,
    driver: UNUSED_DRIVER,
    signal: new AbortController().signal,
    ...overrides,
  }
}

let nextSeq = 0

function event(
  type: string,
  payload: unknown,
  overrides: Partial<DurableEvent> = {},
): DurableEvent {
  nextSeq += 1
  return {
    id: eventId(`evt_${nextSeq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq: nextSeq,
    ts: 1000 + nextSeq,
    traceId: traceId('trace_1'),
    tenantId: TENANT_ID,
    initiator: 'user',
    principal: principalId('usr_1'),
    runId: RUN_ID,
    durability: 'durable',
    payload,
    ...overrides,
  }
}

const RECIPE: ContextAssembledPayload = {
  headNodeId: nodeId('node_1'),
  substitutions: [],
  deviations: [],
  model: 'claude-sonnet-5',
  providerId: 'anthropic',
  modelSettings: { maxOutputTokens: 1024 },
  toolSchemaVersions: ['search@1'],
  assemblyPolicyId: 'whorl/default',
  assemblyPolicyVersion: 1,
  reducerVersion: 'whorl/framework@1',
  rendererVersion: 'anthropic@1',
  resolverVersions: [],
  budgetEstimatorVersion: 'chars-4@1',
  placementPolicy: 'substitute',
  slotOrderingVersions: [],
  restatementSteps: { systemPrompt: 8, tools: 8, slots: 8 },
  includeDate: false,
  includeInterrupted: true,
  assembledAt: 1000,
  renderedHash: 'sha256:abc',
  contextIntegrity: 'reconstructible',
}

/** A scorer that hands the whole summary back, so a test can look at it. */
function capture(): { scorer: Scorer; seen: RunSummary[] } {
  const seen: RunSummary[] = []
  return {
    scorer: {
      id: 'test/capture',
      version: 1,
      score: (run) => {
        seen.push(run)
        return { value: 1 }
      },
    },
    seen,
  }
}

async function foldAll(
  events: readonly DurableEvent[],
  scorers: readonly Scorer[],
  overrides: Partial<StreamStart> = {},
): Promise<readonly ScoreRecord[]> {
  const fold = await createScoringFold(start(overrides), { reader: 'scores', scorers })
  const rows: ScoreRecord[] = []
  for (const one of events) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- events fold in stream order
    rows.push(...(await fold.fold(one)))
  }
  return rows
}

describe('the run summary', () => {
  it('adds up a whole run and scores it at the terminal event', async () => {
    nextSeq = 0
    const { scorer, seen } = capture()
    const rows = await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(STEP_COMPLETED, { stepIndex: 0 }),
        event(CONTEXT_ASSEMBLED, { ...RECIPE, deviations: [{ kind: 'evicted' }] }),
        event(
          MODEL_RESPONSE_COMPLETED,
          {
            stopReason: 'tool-use',
            usage: { normalized: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 } },
            deltaCount: 3,
          },
          {},
        ),
        event(TOOL_CALL_REQUESTED, { name: 'search', arguments: {} }, { toolCallId: CALL_ID }),
        event(
          TOOL_CALL_COMPLETED,
          {
            name: 'search',
            result: {},
            isError: false,
            durationMs: 12,
            fulfilledBy: { kind: 'tool' },
          },
          { toolCallId: CALL_ID },
        ),
        event(STEP_FAILED, { stepIndex: 1, code: 'boom', message: 'it broke' }),
        event(RUN_COMPLETED, { stepCount: 2 }),
      ],
      [scorer],
    )

    expect(rows).toHaveLength(1)
    const summary = seen[0]
    expect(summary).toBeDefined()
    expect(summary).toMatchObject({
      runId: RUN_ID,
      conversationId: CONVERSATION_ID,
      tenantId: TENANT_ID,
      runKind: 'conversation',
      outcome: 'completed',
      steps: 2,
      failedSteps: 1,
      statedStepCount: 2,
      modelCalls: 1,
      failedModelCalls: 0,
      pauses: 0,
      deviations: 1,
      usageReported: true,
      stopReasons: ['tool-use'],
    })
    expect(summary?.usage).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 0,
    })
    expect(summary?.toolCalls).toEqual([
      {
        toolCallId: CALL_ID,
        name: 'search',
        outcome: 'completed',
        isError: false,
        durationMs: 12,
        fulfilledBy: 'tool',
      },
    ])
    expect(summary?.recipe).toMatchObject({ model: 'claude-sonnet-5', providerId: 'anthropic' })
    // `run.started` is seq 1 at ts 1001, `run.completed` seq 8 at ts 1008.
    expect(summary?.durationMs).toBe(7)
  })

  it('writes nothing until the run reaches a terminal event', async () => {
    nextSeq = 0
    const rows = await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(STEP_COMPLETED, { stepIndex: 0 }),
        // A pause is not an ending. The run is still going.
        event(RUN_PAUSED, { stepIndex: 0, head: 'node_1' }),
      ],
      DEFAULT_SCORERS,
    )
    expect(rows).toEqual([])
  })

  it('names a denied call from the request that asked for it', async () => {
    nextSeq = 0
    const { scorer, seen } = capture()
    await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(TOOL_CALL_REQUESTED, { name: 'deploy', arguments: {} }, { toolCallId: CALL_ID }),
        event(TOOL_CALL_DENIED, { code: 'unknown-tool', message: 'no' }, { toolCallId: CALL_ID }),
        event(RUN_FAILED, { code: 'over-hard-limit', message: 'too big' }),
      ],
      [scorer],
    )
    expect(seen[0]?.toolCalls).toEqual([
      { toolCallId: CALL_ID, name: 'deploy', outcome: 'denied', failureCode: 'unknown-tool' },
    ])
    expect(seen[0]).toMatchObject({ outcome: 'failed', failureCode: 'over-hard-limit' })
  })

  it('takes a cancellation partial spend off the cancellation itself', async () => {
    nextSeq = 0
    const { scorer, seen } = capture()
    await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(RUN_CANCELLED, {
          stepIndex: 0,
          parts: [],
          deltaCount: 2,
          usage: { normalized: { inputTokens: 40, outputTokens: 3 } },
        }),
      ],
      [scorer],
    )
    expect(seen[0]).toMatchObject({ outcome: 'cancelled', usageReported: true })
    expect(seen[0]?.usage.inputTokens).toBe(40)
  })

  it('carries the eval block onto every row it writes', async () => {
    nextSeq = 0
    const rows = await foldAll(
      [
        event(RUN_STARTED, {
          runKind: 'eval',
          eval: { sourceCaseRef: 'case_7', experimentRef: 'exp_1', trialIndex: 2 },
        }),
        event(RUN_COMPLETED, { stepCount: 0 }),
      ],
      [runCompleted],
    )
    expect(rows[0]).toMatchObject({
      runKind: 'eval',
      caseRef: 'case_7',
      experimentRef: 'exp_1',
      trialIndex: 2,
    })
    expect(rows[0]).not.toHaveProperty('variantId')
  })

  it('says which recorded run a replay was a score of', async () => {
    nextSeq = 0
    const source = runId('run_recorded')
    const rows = await foldAll(
      [
        event(RUN_STARTED, {
          runKind: 'eval',
          eval: { sourceRunId: source, sourceConversationId: conversationId('conv_source') },
        }),
        event(RUN_COMPLETED, { stepCount: 0 }),
      ],
      [runCompleted],
    )
    expect(rows[0]).toMatchObject({
      runKind: 'eval',
      sourceRunId: source,
      sourceConversationId: 'conv_source',
    })
    // No case behind this one, and the key is left out rather than written
    // with nothing in it — a store that keeps objects would hand it back.
    expect(rows[0]).not.toHaveProperty('caseRef')
  })

  it('leaves caseRef off a production run', async () => {
    nextSeq = 0
    const rows = await foldAll(
      [event(RUN_STARTED, { runKind: 'conversation' }), event(RUN_COMPLETED, { stepCount: 0 })],
      [runCompleted],
    )
    expect(rows[0]).not.toHaveProperty('caseRef')
  })

  it('scores a sub-run as itself, carrying the parent', async () => {
    nextSeq = 0
    const parent = runId('run_parent')
    const rows = await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }, { parentRunId: parent }),
        event(RUN_COMPLETED, { stepCount: 1 }, { parentRunId: parent }),
      ],
      [runCompleted],
    )
    expect(rows[0]).toMatchObject({ runId: RUN_ID, parentRunId: parent })
  })
})

describe('rewinding', () => {
  it('reads from the start of the stream, because half a run is not a summary', async () => {
    const fold = await createScoringFold(start(), { reader: 'scores', scorers: DEFAULT_SCORERS })
    expect(fold.fromSeq).toBe(1)
  })

  it('sits inert on a run already folded through its terminal event', async () => {
    nextSeq = 0
    const rows = await foldAll([event(RUN_COMPLETED, { stepCount: 1 })], DEFAULT_SCORERS, {
      checkpointSeq: 9,
      driver: {
        ...UNUSED_DRIVER,
        read: () =>
          Promise.resolve([
            {
              seq: 9,
              bytes: new TextEncoder().encode(
                JSON.stringify({ ...event(RUN_COMPLETED, { stepCount: 1 }), seq: 9 }),
              ),
            },
          ]),
      },
    })
    expect(rows).toEqual([])
  })

  it('rewinds when the checkpoint sits on a record that is not the end', async () => {
    nextSeq = 0
    const fold = await createScoringFold(
      start({
        checkpointSeq: 4,
        driver: {
          ...UNUSED_DRIVER,
          read: () =>
            Promise.resolve([
              {
                seq: 4,
                bytes: new TextEncoder().encode(
                  JSON.stringify({ ...event(STEP_COMPLETED, { stepIndex: 0 }), seq: 4 }),
                ),
              },
            ]),
        },
      }),
      { reader: 'scores', scorers: DEFAULT_SCORERS },
    )
    expect(fold.fromSeq).toBe(1)
  })

  it('scores nothing on a conversation stream', async () => {
    nextSeq = 0
    const fold = await createScoringFold(
      start({
        stream: { scope: 'conversation', tenantId: TENANT_ID, conversationId: CONVERSATION_ID },
      }),
      { reader: 'scores', scorers: DEFAULT_SCORERS },
    )
    expect(await fold.fold(event(RUN_COMPLETED, { stepCount: 1 }))).toEqual([])
  })
})

describe('the scorers', () => {
  const base: RunSummary = {
    tenantId: TENANT_ID,
    conversationId: CONVERSATION_ID,
    runId: RUN_ID,
    traceId: traceId('trace_1'),
    principal: principalId('usr_1'),
    runKind: 'conversation',
    outcome: 'completed',
    endedAt: 2000,
    steps: 3,
    failedSteps: 0,
    modelCalls: 3,
    failedModelCalls: 0,
    pauses: 0,
    stopReasons: [],
    usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
    usageReported: true,
    toolCalls: [],
    deviations: 0,
  }

  it('reports a completion as a pass and a cancellation as a failure', () => {
    expect(runCompleted.score(base)).toEqual({ value: 1, passed: true })
    expect(runCompleted.score({ ...base, outcome: 'cancelled' })).toEqual({
      value: 0,
      passed: false,
    })
  })

  it('counts a tool answering "no" as a failure', () => {
    const summary: RunSummary = {
      ...base,
      toolCalls: [
        { toolCallId: CALL_ID, name: 'search', outcome: 'completed', isError: true },
        { toolCallId: toolCallId('call_2'), name: 'read', outcome: 'completed', isError: false },
        { toolCallId: toolCallId('call_3'), name: 'write', outcome: 'failed' },
      ],
    }
    expect(toolFailures.score(summary)).toEqual({ value: 2, passed: false })
    expect(toolCalled('search').score(summary)).toEqual({ value: 1, passed: true })
    expect(toolSucceeded('search').score(summary)).toEqual({ value: 0, passed: false })
    expect(toolSucceeded('read').score(summary)).toEqual({ value: 1, passed: true })
  })

  it('declines rather than reporting zero tokens nobody reported', () => {
    expect(tokensUsed.score(base)).toEqual({ value: 14 })
    expect(tokensUsed.score({ ...base, usageReported: false })).toBeUndefined()
  })

  it('measures steps and deviations without claiming a verdict on steps', () => {
    expect(stepCount.score(base)).toEqual({ value: 3 })
    expect(contextDeviations.score({ ...base, deviations: 2 })).toEqual({ value: 2, passed: false })
  })

  it('checks only the recipe fields it was given, and declines with no recipe', () => {
    const withRecipe: RunSummary = {
      ...base,
      recipe: {
        model: 'claude-sonnet-5',
        providerId: 'anthropic',
        modelSettings: { maxOutputTokens: 1024 },
        restatementSteps: { systemPrompt: 8, tools: 8, slots: 8 },
        assemblyPolicyId: 'whorl/default',
        assemblyPolicyVersion: 1,
        reducerVersion: 'whorl/framework@1',
        rendererVersion: 'anthropic@1',
        budgetEstimatorVersion: 'chars-4@1',
        placementPolicy: 'substitute',
        toolSchemaVersions: ['search@1'],
        resolverVersions: [],
        slotOrderingVersions: [],
        includeDate: false,
        includeInterrupted: true,
        contextIntegrity: 'reconstructible',
      },
    }
    expect(recipeMatches({ model: 'claude-sonnet-5' }).score(withRecipe)).toEqual({
      value: 1,
      passed: true,
    })
    expect(recipeMatches({ model: 'claude-opus-5' }).score(withRecipe)).toEqual({
      value: 0,
      passed: false,
    })
    expect(recipeMatches({ toolSchemaVersions: ['search@1'] }).score(withRecipe)).toEqual({
      value: 1,
      passed: true,
    })
    expect(recipeMatches({ model: 'claude-sonnet-5' }).score(base)).toBeUndefined()
  })

  it('compares a cache breakpoint by its contents, not by which object it is', () => {
    // Two objects are never the same object. A check that compared them that way
    // would report "misconfigured" on every run, forever.
    const withRecipe: RunSummary = {
      ...base,
      recipe: {
        model: 'claude-sonnet-5',
        providerId: 'anthropic',
        modelSettings: { maxOutputTokens: 1024 },
        restatementSteps: { systemPrompt: 8, tools: 8, slots: 8 },
        assemblyPolicyId: 'whorl/default',
        assemblyPolicyVersion: 3,
        reducerVersion: 'whorl/framework@1',
        rendererVersion: 'anthropic@1',
        budgetEstimatorVersion: 'chars-4@1',
        placementPolicy: 'substitute',
        toolSchemaVersions: ['search@1'],
        resolverVersions: [],
        slotOrderingVersions: [],
        includeDate: false,
        includeInterrupted: true,
        cacheBreakpoint: { region: 'transcript', nodeId: nodeId('node_7') },
        contextIntegrity: 'reconstructible',
      },
    }
    expect(
      recipeMatches({ cacheBreakpoint: { region: 'transcript', nodeId: nodeId('node_7') } }).score(
        withRecipe,
      ),
    ).toEqual({ value: 1, passed: true })
    expect(
      recipeMatches({ cacheBreakpoint: { region: 'transcript', nodeId: nodeId('node_8') } }).score(
        withRecipe,
      ),
    ).toEqual({ value: 0, passed: false })
    expect(recipeMatches({ cacheBreakpoint: { region: 'system' } }).score(withRecipe)).toEqual({
      value: 0,
      passed: false,
    })
  })
})

describe('the recipe summary', () => {
  async function summaryOf(payload: ContextAssembledPayload): Promise<RunSummary> {
    nextSeq = 0
    const { scorer, seen } = capture()
    await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(CONTEXT_ASSEMBLED, payload),
        event(RUN_COMPLETED, { stepCount: 1 }),
      ],
      [scorer],
    )
    const summary = seen[0]
    if (summary === undefined) throw new Error('the fold scored nothing')
    return summary
  }

  async function recipeOf(payload: ContextAssembledPayload): Promise<RecipeSummary | undefined> {
    return (await summaryOf(payload)).recipe
  }

  it('carries every field the record stated', async () => {
    const recipe = await recipeOf({
      ...RECIPE,
      assemblyPolicyVersion: 3,
      slotBlockPosition: 'before',
      dataNotice: false,
      memberRendererVersions: ['whorl-test/table-row@1'],
      cacheBreakpoint: { region: 'transcript', nodeId: nodeId('node_1') },
    })
    expect(recipe).toEqual({
      model: 'claude-sonnet-5',
      providerId: 'anthropic',
      modelSettings: { maxOutputTokens: 1024 },
      restatementSteps: { systemPrompt: 8, tools: 8, slots: 8 },
      assemblyPolicyId: 'whorl/default',
      assemblyPolicyVersion: 3,
      reducerVersion: 'whorl/framework@1',
      rendererVersion: 'anthropic@1',
      budgetEstimatorVersion: 'chars-4@1',
      placementPolicy: 'substitute',
      slotBlockPosition: 'before',
      dataNotice: false,
      toolSchemaVersions: ['search@1'],
      resolverVersions: [],
      memberRendererVersions: ['whorl-test/table-row@1'],
      slotOrderingVersions: [],
      includeDate: false,
      includeInterrupted: true,
      cacheBreakpoint: { region: 'transcript', nodeId: nodeId('node_1') },
      contextIntegrity: 'reconstructible',
    })
  })

  it('leaves out what the record did not state, rather than inventing it', async () => {
    const recipe = await recipeOf(RECIPE)
    expect(recipe).toBeDefined()
    // An absent key, not a key holding undefined. "No renderer ran" and "this
    // record predates the field" are different facts, and neither is an empty
    // list this fold made up.
    expect(recipe).not.toHaveProperty('slotBlockPosition')
    expect(recipe).not.toHaveProperty('dataNotice')
    expect(recipe).not.toHaveProperty('memberRendererVersions')
    expect(recipe).not.toHaveProperty('cacheBreakpoint')
    expect(recipe?.model).toBe('claude-sonnet-5')
  })

  it('shows a changed prompt under an unchanged version, and never the text', async () => {
    const withPrompt = (text: string) =>
      recipeOf({
        ...RECIPE,
        systemPrompt: { value: text, hash: systemPromptHash(text) },
        systemPromptVersion: 'notes@1',
      })
    const before = await withPrompt('Be brief.')
    const after = await withPrompt('Be thorough.')
    expect(before?.systemPromptVersion).toBe(after?.systemPromptVersion)
    expect(before?.systemPromptHash).toBe(systemPromptHash('Be brief.'))
    expect(after?.systemPromptHash).not.toBe(before?.systemPromptHash)
    expect(JSON.stringify(before)).not.toContain('Be brief.')
  })

  it('reads the prompt hash off a step that only pointed back at the text', async () => {
    const hash = systemPromptHash('Be brief.')
    expect((await recipeOf({ ...RECIPE, systemPrompt: { hash, seq: 2 } }))?.systemPromptHash).toBe(
      hash,
    )
  })

  it('lets a recipe check see a variant that moved only the temperature', async () => {
    // Without the model settings in the summary, two runs differing only here
    // look identically configured — which is the silent wrong conclusion this
    // scorer exists to catch.
    const cool = await summaryOf({
      ...RECIPE,
      modelSettings: { maxOutputTokens: 1024, temperature: 0.2 },
    })
    const hot = await summaryOf({
      ...RECIPE,
      modelSettings: { maxOutputTokens: 1024, temperature: 0.9 },
    })

    const check = recipeMatches({ modelSettings: { maxOutputTokens: 1024, temperature: 0.2 } })
    expect(check.score(cool)).toEqual({ value: 1, passed: true })
    expect(check.score(hot)).toEqual({ value: 0, passed: false })
  })

  it('carries the restatement cadence, which changes the bytes past its own step count', async () => {
    const recipe = await recipeOf({
      ...RECIPE,
      restatementSteps: { systemPrompt: 2, tools: 4, slots: 6 },
    })
    expect(recipe?.restatementSteps).toStrictEqual({ systemPrompt: 2, tools: 4, slots: 6 })
  })
})

describe('a scorer that misbehaves', () => {
  it('becomes a row saying so, rather than stopping the stream', async () => {
    nextSeq = 0
    const thrower: Scorer = {
      id: 'test/throws',
      version: 1,
      score: () => {
        throw new Error('bad scorer')
      },
    }
    const rows = await foldAll(
      [event(RUN_STARTED, { runKind: 'conversation' }), event(RUN_COMPLETED, { stepCount: 0 })],
      [thrower, runCompleted],
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]?.outcome).toEqual({ state: 'failed', message: 'bad scorer' })
    expect(rows[1]?.outcome).toEqual({ state: 'scored', value: 1, passed: true })
  })

  it('writes no row at all when a scorer declines', async () => {
    nextSeq = 0
    const quiet: Scorer = { id: 'test/quiet', version: 1, score: () => undefined }
    const rows = await foldAll(
      [event(RUN_STARTED, { runKind: 'conversation' }), event(RUN_COMPLETED, { stepCount: 0 })],
      [quiet],
    )
    expect(rows).toEqual([])
  })

  it('keys a row by the closing event, the scorer, and its version', async () => {
    nextSeq = 0
    const v1: Scorer = { id: 'test/s', version: 1, score: () => ({ value: 1 }) }
    const v2: Scorer = { id: 'test/s', version: 2, score: () => ({ value: 2 }) }
    const rows = await foldAll(
      [event(RUN_STARTED, { runKind: 'conversation' }), event(RUN_COMPLETED, { stepCount: 0 })],
      [v1, v2],
    )
    // Re-scoring is append. A new version must not land on top of the old score.
    expect(rows[0]?.id).not.toBe(rows[1]?.id)
    expect(rows[0]?.sourceEventId).toBe(rows[1]?.sourceEventId)
  })
})

describe('the events a score never reads', () => {
  it('holds no content from a model response or a tool result', async () => {
    nextSeq = 0
    const { scorer, seen } = capture()
    await foldAll(
      [
        event(RUN_STARTED, { runKind: 'conversation' }),
        event(MODEL_RESPONSE_FAILED, {
          code: 'overloaded',
          message: 'busy',
          parts: [{ kind: 'text', text: 'a secret half-answer' }],
          deltaCount: 1,
        }),
        event(
          TOOL_CALL_FAILED,
          { name: 'search', code: 'timeout', message: 'slow', durationMs: 900 },
          { toolCallId: CALL_ID },
        ),
        event(RUN_FAILED, { code: 'model-error', message: 'gave up' }),
      ],
      [scorer],
    )
    expect(JSON.stringify(seen[0])).not.toContain('secret')
    expect(seen[0]).toMatchObject({ modelCalls: 1, failedModelCalls: 1 })
    expect(seen[0]?.toolCalls[0]).toEqual({
      toolCallId: CALL_ID,
      name: 'search',
      outcome: 'failed',
      durationMs: 900,
      failureCode: 'timeout',
    })
  })
})
