/**
 * The replay driver, against real streams in a memory driver.
 *
 * Every test here records a run the ordinary way first — real handlers, real
 * tools, no shim — and then replays it. That is the only way to know the
 * fixtures, the copied transcript, and the events line up with what a live run
 * actually writes.
 */

import { foldStream } from '../conversation/fold.js'
import { conversationId, runId, tenantId, type DurableEvent, type RunId } from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import {
  CONTEXT_ASSEMBLED,
  readStream,
  RUN_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_FAILED,
  TOOL_CALL_STARTED,
  type ContextAssembledPayload,
  type StepSettingsFunction,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallStartedPayload,
} from '../run/index.js'
import type { ToolEvalSpec } from '../tools/index.js'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  countingTools,
  explodingTools,
  failingTools,
  jsonRenderer,
  NOW,
  PAY,
  recordRun,
  recordSlotRun,
  REPLAY_SCOPE,
  specifiedTools,
  MODEL_SETTINGS,
  scriptedModel,
  SEARCH,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  STORM_CALLED,
  CONTEXT,
  type ScriptedStep,
} from './replay.test-support.js'
import { replayRun, ReplayError, type ReplayRequest, type ReplayResult } from './replay.js'

/** The recording every test replays: the model searches, then answers. */
const SEARCHED: readonly ScriptedStep[] = [
  { text: 'looking', toolCalls: [{ id: 'call_1', name: 'search', args: { query: 'whorl' } }] },
  { text: 'two hits' },
]

let driver: StorageDriver

beforeEach(() => {
  driver = new MemoryDriver()
})

type Overrides = Partial<Omit<ReplayRequest, 'driver' | 'source' | 'into'>>

async function replay(
  sourceRunId: RunId,
  script: readonly ScriptedStep[],
  over: Overrides = {},
): Promise<ReplayResult> {
  const tools = countingTools()
  return replayRun({
    driver,
    source: { scope: SOURCE_SCOPE, runId: sourceRunId },
    into: REPLAY_SCOPE,
    secretHashKey: SECRET_HASH_KEY,
    context: CONTEXT,
    renderer: jsonRenderer,
    adapter: scriptedModel(script),
    model: 'fake-1',
    modelSettings: MODEL_SETTINGS,
    assembly: { budgetLimit: 100_000, tools: [SEARCH, PAY] },
    tools: tools.registry,
    now: NOW,
    ...over,
  })
}

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

async function replayEvents(outcome: ReplayResult): Promise<readonly DurableEvent[]> {
  return readStream(driver, {
    scope: 'run',
    tenantId: outcome.replay.scope.tenantId,
    conversationId: outcome.replay.scope.conversationId,
    runId: outcome.replay.runId,
  })
}

describe('replaying a recorded run', () => {
  it('reaches the same tool calls and completes', async () => {
    const tools = countingTools()
    const recorded = await recordRun(driver, SEARCHED, tools.registry)
    expect(recorded.status).toBe('completed')
    expect(tools.calls).toEqual(['search'])

    const outcome = await replay(recorded.runId, SEARCHED)

    expect(outcome.result.status).toBe('completed')
    expect(types(await replayEvents(outcome))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'tool.call.requested',
      'tool.call.started',
      'tool.call.completed',
      'step.completed',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
  })

  it('is its own run, in its own conversation, with its own id', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const outcome = await replay(recorded.runId, SEARCHED)

    expect(outcome.replay.runId).not.toBe(recorded.runId)
    expect(outcome.replay.scope).toEqual(REPLAY_SCOPE)
    expect(outcome.source.runId).toBe(recorded.runId)
  })

  it('says on run.started that it is an eval, and of what', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const outcome = await replay(recorded.runId, SEARCHED, {
      eval: { experimentRef: 'exp_1', variantId: 'v2', trialIndex: 3 },
    })

    const started = (await replayEvents(outcome)).find((event) => event.type === RUN_STARTED)
    expect(started?.payload).toEqual({
      runKind: 'eval',
      eval: {
        sourceRunId: recorded.runId,
        sourceConversationId: SOURCE_SCOPE.conversationId,
        experimentRef: 'exp_1',
        variantId: 'v2',
        trialIndex: 3,
      },
    })
  })

  it('copies the recorded transcript and leaves the source conversation alone', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const sourceBefore = await foldStream(driver, {
      scope: 'conversation',
      ...SOURCE_SCOPE,
    })

    const outcome = await replay(recorded.runId, SEARCHED)

    // One message copied: the question that started the recorded run. The
    // recording's own answers are not copied — the replay writes its own.
    expect(outcome.seededMessages).toBe(1)
    const sourceAfter = await foldStream(driver, { scope: 'conversation', ...SOURCE_SCOPE })
    expect(sourceAfter.head).toBe(sourceBefore.head)
    expect(sourceAfter.nodes.size).toBe(sourceBefore.nodes.size)

    const replayed = await foldStream(driver, { scope: 'conversation', ...REPLAY_SCOPE })
    // The copy, then the assistant's answer, the tool result, and the last answer.
    expect([...replayed.nodes.values()].map((node) => node.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ])
  })

  it('copies the skills the recorded message called', async () => {
    const skills = [STORM_CALLED]
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry, { skills })
    await replay(recorded.runId, SEARCHED)
    const replayed = await foldStream(driver, { scope: 'conversation', ...REPLAY_SCOPE })
    expect([...replayed.nodes.values()][0]?.skills).toStrictEqual(skills)
  })

  it('answers every call from the recording and names the call that answered', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const outcome = await replay(recorded.runId, SEARCHED)

    const completed = (await replayEvents(outcome)).find(
      (event) => event.type === TOOL_CALL_COMPLETED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as ToolCallCompletedPayload
    expect(payload.fulfilledBy).toEqual({
      kind: 'system',
      fixture: {
        sourceRunId: recorded.runId,
        sourceToolCallId: 'call_1',
        matchTier: 'exact',
      },
    })
    expect(payload.result.kind === 'inline' && payload.result.data).toBe('two hits')
  })

  it('runs no tool at all, not even one that changes the world', async () => {
    const paying: readonly ScriptedStep[] = [
      { text: 'paying', toolCalls: [{ id: 'call_1', name: 'pay', args: { amount: 10 } }] },
      { text: 'paid' },
    ]
    const recorded = await recordRun(driver, paying, countingTools().registry)

    const tools = explodingTools()
    const outcome = await replayRun({
      driver,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(paying),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      // Handlers that record being entered and then throw. The driver reads
      // this for its declarations and never hands it to the loop, so there is
      // no path from here to one of them.
      tools: tools.registry,
      now: NOW,
    })

    expect(outcome.result.status).toBe('completed')
    expect(tools.entered).toEqual([])
    const events = await replayEvents(outcome)
    // Nothing threw, so nothing ran: a handler that had been entered would have
    // turned this call into a failure.
    expect(types(events)).not.toContain('tool.call.failed')
    // The intent record still says the tool changes the world, and the call
    // still crossed the barrier. It just had nothing to execute.
    const started = events.find((event) => event.type === TOOL_CALL_STARTED)?.payload
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((started as ToolCallStartedPayload | undefined)?.effectful).toBe(true)
    const completed = events.find((event) => event.type === TOOL_CALL_COMPLETED)?.payload
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    expect((completed as ToolCallCompletedPayload | undefined)?.fulfilledBy.kind).toBe('system')
  })

  it('fails the call and events it when nothing recorded matches', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const missing: readonly ScriptedStep[] = [
      { text: 'looking', toolCalls: [{ id: 'call_9', name: 'search', args: { query: 'other' } }] },
      { text: 'nothing then' },
    ]

    const outcome = await replay(recorded.runId, missing)

    // The call fails; the step does not. The model is told and carries on,
    // which is the same thing a tool that threw would get.
    expect(outcome.result.status).toBe('completed')
    const events = await replayEvents(outcome)
    expect(types(events)).toContain('tool.call.failed')
    expect(types(events)).toContain('run.completed')
    const failed = events.find((event) => event.type === TOOL_CALL_FAILED)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = failed?.payload as ToolCallFailedPayload
    expect(payload.code).toBe('fixture-miss')
    expect(payload.fulfilledBy).toEqual({ kind: 'system' })
  })

  it('answers a miss with the declared stand-in when the tool asks for one', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    const missing: readonly ScriptedStep[] = [
      { text: 'looking', toolCalls: [{ id: 'call_9', name: 'search', args: { query: 'other' } }] },
      { text: 'fine' },
    ]
    const spec: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'stub',
      stubResult: { content: 'nothing found' },
    }

    const outcome = await replay(recorded.runId, missing, {
      specs: new Map([['search', spec]]),
    })

    const completed = (await replayEvents(outcome)).find(
      (event) => event.type === TOOL_CALL_COMPLETED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as ToolCallCompletedPayload
    // A stand-in has no recorded call behind it, so it carries no fixture
    // block. That absence is how a reader tells one from a match.
    expect(payload.fulfilledBy).toEqual({ kind: 'system' })
    expect(payload.result.kind === 'inline' && payload.result.data).toBe('nothing found')
  })

  it('matches with the spec the tool was registered with', async () => {
    const recorded = await recordRun(
      driver,
      [
        {
          text: 'looking',
          toolCalls: [
            { id: 'call_1', name: 'search', args: { query: 'whorl', requestId: 'req_1' } },
          ],
        },
        { text: 'two hits' },
      ],
      specifiedTools(),
    )
    expect(recorded.status).toBe('completed')

    // A different request id, which the registered spec calls incidental. With
    // the strict default this would miss and fail the step.
    const outcome = await replay(
      recorded.runId,
      [
        {
          text: 'looking',
          toolCalls: [
            { id: 'call_2', name: 'search', args: { query: 'whorl', requestId: 'req_2' } },
          ],
        },
        { text: 'two hits' },
      ],
      { tools: specifiedTools() },
    )

    const completed = (await replayEvents(outcome)).find(
      (event) => event.type === TOOL_CALL_COMPLETED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as ToolCallCompletedPayload
    expect(payload.fulfilledBy.fixture?.matchTier).toBe('exact')
    expect(payload.result.kind === 'inline' && payload.result.data).toBe('two hits')
  })

  it('lets the request override the spec a tool was registered with', async () => {
    const recorded = await recordRun(driver, SEARCHED, specifiedTools())
    expect(recorded.status).toBe('completed')

    // The registered spec calls the request id incidental and would strip it,
    // matching at exact. This replay says the whole argument list has to agree.
    const strict: ToolEvalSpec = {
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'fail',
    }
    const outcome = await replay(
      recorded.runId,
      [
        {
          text: 'looking',
          toolCalls: [
            { id: 'call_2', name: 'search', args: { query: 'whorl', requestId: 'req_9' } },
          ],
        },
        { text: 'no answer' },
      ],
      { tools: specifiedTools(), specs: new Map([['search', strict]]) },
    )

    const failed = (await replayEvents(outcome)).find((event) => event.type === TOOL_CALL_FAILED)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = failed?.payload as ToolCallFailedPayload
    expect(payload.code).toBe('fixture-miss')
  })

  it('replays a recorded failure as a failure, not as a result that says no', async () => {
    const recorded = await recordRun(driver, SEARCHED, failingTools())
    expect(recorded.status).toBe('completed')

    const outcome = await replay(recorded.runId, SEARCHED)

    const failed = (await replayEvents(outcome)).find((event) => event.type === TOOL_CALL_FAILED)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = failed?.payload as ToolCallFailedPayload
    expect(payload.code).toBe('timeout')
    expect(payload.message).toBe('the index did not answer in time')
    expect(payload.fulfilledBy?.fixture).toEqual({
      sourceRunId: recorded.runId,
      sourceToolCallId: 'call_1',
      matchTier: 'exact',
    })
  })
})

describe('a replay that cannot be set up', () => {
  /** A replay request with one thing wrong with it. Nothing should reach the log. */
  async function refused(over: Partial<ReplayRequest>): Promise<unknown> {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry)
    return replayRun({
      driver,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel(SEARCHED),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      now: NOW,
      ...over,
    })
  }

  it('refuses to write into the conversation it reads', async () => {
    const attempt = refused({ into: SOURCE_SCOPE })
    await expect(attempt).rejects.toThrow(ReplayError)
    await expect(attempt).rejects.toThrow('may not write into')
  })

  it('refuses to cross tenants', async () => {
    const elsewhere = { tenantId: tenantId('other'), conversationId: conversationId('conv_x') }
    await expect(refused({ into: elsewhere })).rejects.toThrow('a replay stays in')
  })

  it('refuses a run that never assembled anything', async () => {
    await expect(
      refused({ source: { scope: SOURCE_SCOPE, runId: runId('run_never') } }),
    ).rejects.toThrow('never assembled')
  })

  it('replays a run that declared a slot and put nothing in it', async () => {
    const recorded = await recordSlotRun(driver, [{ text: 'nothing pinned' }], { pin: false })
    expect(recorded.status).toBe('completed')

    const outcome = await replayRun({
      driver,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'nothing pinned' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      now: NOW,
    })

    // An empty slot put nothing in the prompt, so there is nothing the replay
    // has to rebuild and no reason to refuse it.
    expect(outcome.result.status).toBe('completed')
  })

  it('refuses a run whose prompt held slot content, which it could not rebuild', async () => {
    const recorded = await recordSlotRun(driver, [{ text: 'the flaky test' }])
    expect(recorded.status).toBe('completed')

    const attempt = replayRun({
      driver,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      into: REPLAY_SCOPE,
      secretHashKey: SECRET_HASH_KEY,
      context: CONTEXT,
      renderer: jsonRenderer,
      adapter: scriptedModel([{ text: 'the flaky test' }]),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      now: NOW,
    })

    await expect(attempt).rejects.toThrow(ReplayError)
    await expect(attempt).rejects.toThrow('slot content')
    // Nothing was written: the replay's conversation was never opened.
    expect(await driver.listStreams(REPLAY_SCOPE)).toStrictEqual([])
  })
})

/** Step 0 must search on a small model. Every later step answers on a big one. */
const TWO_ROLES: StepSettingsFunction = (step) =>
  step.toolCalls.length === 0
    ? { model: 'small', toolChoice: { kind: 'tool', name: 'search' } }
    : { model: 'big', toolChoice: { kind: 'none' } }

function recipesOf(events: readonly DurableEvent[]): ContextAssembledPayload[] {
  return (
    events
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

/** What each step chose: its model and its tool choice. */
function choiceOf(recipe: ContextAssembledPayload): unknown {
  return [recipe.model, recipe.toolChoice]
}

describe('replaying a run whose steps chose their own settings', () => {
  it('makes the same choice on every step, and renders the same bytes', async () => {
    const recorded = await recordRun(driver, SEARCHED, countingTools().registry, {
      stepSettings: TWO_ROLES,
    })
    expect(recorded.status).toBe('completed')
    const source = recipesOf(
      await readStream(driver, { scope: 'run', ...SOURCE_SCOPE, runId: recorded.runId }),
    )

    const outcome = await replay(recorded.runId, SEARCHED, { stepSettings: TWO_ROLES })
    expect(outcome.result.status).toBe('completed')
    const replayed = recipesOf(await replayEvents(outcome))

    expect(source.map(choiceOf)).toStrictEqual([
      ['small', { kind: 'tool', name: 'search' }],
      ['big', { kind: 'none' }],
    ])
    expect(replayed.map(choiceOf)).toStrictEqual(source.map(choiceOf))
    expect(replayed.map((recipe) => recipe.renderedHash)).toStrictEqual(
      source.map((recipe) => recipe.renderedHash),
    )
  })
})

describe('replaying as a named agent', () => {
  it('binds the new conversation and names the agent on the run', async () => {
    const source = await recordRun(driver, SEARCHED, countingTools().registry)
    const { replay: replayed } = await replay(source.runId, SEARCHED, { agent: 'weather' })

    const tree = await foldStream(driver, { scope: 'conversation', ...REPLAY_SCOPE })
    expect(tree.agent).toBe('weather')
    const events = await readStream(driver, {
      scope: 'run',
      ...REPLAY_SCOPE,
      runId: replayed.runId,
    })
    expect(events.find((event) => event.type === RUN_STARTED)?.payload).toMatchObject({
      runKind: 'eval',
      agent: 'weather',
    })
  })
})
