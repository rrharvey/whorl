/**
 * Recovering runs a crash left open: ending them, and carrying them on.
 *
 * A crash is a run whose process stops part-way. Here the process is the test
 * itself: a tool handler or a model call that never returns leaves the run
 * exactly where a killed process would, with whatever was flushed on disk and
 * the rest lost in a buffer nobody will write. A second conversation writer,
 * opened the way a restarted host opens one, then recovers.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
  type ToolCall,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId as toRunId,
  stepId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type RunId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import {
  toolRegistry,
  type ToolContext,
  type ToolDeclaration,
  type ToolHandler,
  type ToolResult,
} from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest } from './loop.js'
import type { ModelAdapter } from './model.js'
import { readStream } from './read.js'
import { PROCESS_ENDED, recoverRuns, type CarryOn, type UnknownOutcomeHandler } from './recover.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'
import { reconcile } from './resume.js'
import { openRun, type RunWriter, type StageRefs } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_recover'),
}
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}
const RECOVERY: CommandContext = {
  traceId: traceId('trace_recovery'),
  initiator: 'system',
  principal: principalId('svc_recovery'),
}
const RUN = toRunId('run_crashed')

const renderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body: new TextEncoder().encode(JSON.stringify({ blocks: input.blocks.length })),
      modelSettings: input.modelSettings,
    }
  },
}

/** A tool that saves a note. What it promises about running twice is set per test. */
function noteTool(effectful: boolean, honorsIdempotencyKey: boolean): ToolDeclaration {
  const base = {
    name: 'save_note',
    description: 'Saves a note',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
  }
  return effectful ? { ...base, effectful, honorsIdempotencyKey } : { ...base, effectful }
}

const NOTE_CALL: ToolCall = {
  toolCallId: toolCallId('call_note'),
  name: 'save_note',
  arguments: inlineText('{"text":"buy milk"}', ['tool-io'], 'application/json'),
}

/** Never settles, the way a call looks to a process that died while it ran. */
const never = <T>(): Promise<T> =>
  new Promise<T>(() => {
    // Left pending on purpose.
  })

/** A promise and the function that settles it, for waiting until a hanging call is reached. */
function signal(): { readonly reached: Promise<void>; readonly reach: () => void } {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { reached: promise, reach: () => resolve() }
}

/** A handler that hangs, and records the context of every call. */
function hangingHandler(
  declaration: ToolDeclaration,
  seen: ToolContext[],
  reach: () => void,
): ToolHandler {
  // A declaration built by `noteTool` matches whichever handler type its flag says.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return {
    declaration,
    run: (_args: unknown, context: ToolContext) => {
      seen.push(context)
      reach()
      return never<ToolResult>()
    },
  } as ToolHandler
}

/** A model adapter whose request goes out and never comes back. */
function hangingAdapter(reach: () => void): ModelAdapter {
  return {
    providerId: 'fake',
    send: () => {
      reach()
      return never()
    },
  }
}

/** A handler that answers, and records every call. */
function answeringHandler(declaration: ToolDeclaration, seen: ToolContext[]): ToolHandler {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return {
    declaration,
    run: (_args: unknown, context: ToolContext) => {
      seen.push(context)
      return { content: 'saved' }
    },
  } as ToolHandler
}

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

function driver(): StorageDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return store
}

/** A conversation with the user's question in it, as the process that will crash opened it. */
async function asked(store: StorageDriver, agent?: string): Promise<ConversationWriter> {
  const conversation = await openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY })
  const sent = await conversation.appendMessage({
    ...USER,
    ...(agent === undefined ? {} : { agent }),
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('remember to buy milk')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return conversation
}

/** The writer a restarted process opens. It takes over from the one that crashed. */
function restarted(store: StorageDriver): Promise<ConversationWriter> {
  return openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY })
}

function turn(
  store: StorageDriver,
  conversation: ConversationWriter,
  over: Partial<TurnRequest> = {},
): TurnRequest {
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer,
    adapter: fakeModel([{ toolCalls: [NOTE_CALL] }, {}]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    runId: RUN,
    ...over,
  }
}

/**
 * Starts a turn whose tool never returns, and waits until the tool is
 * running. What is on disk then is what a crash at that moment leaves.
 */
async function crashInTool(
  store: StorageDriver,
  declaration: ToolDeclaration,
): Promise<{ readonly seen: ToolContext[] }> {
  const conversation = await asked(store)
  const seen: ToolContext[] = []
  const { reached, reach } = signal()
  void runTurn(
    turn(store, conversation, { tools: toolRegistry([hangingHandler(declaration, seen, reach)]) }),
  )
  await reached
  return { seen }
}

/** Starts a turn whose model request never comes back, and waits until it has gone out. */
async function crashInRequest(store: StorageDriver): Promise<void> {
  const conversation = await asked(store)
  const { reached, reach } = signal()
  void runTurn(turn(store, conversation, { adapter: hangingAdapter(reach) }))
  await reached
}

const runEvents = (store: StorageDriver, runId: RunId = RUN): Promise<readonly DurableEvent[]> =>
  readStream(store, { scope: 'run', ...SCOPE, runId })

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

/** The settings a restarted host carries a run on with. The model answers `noted`. */
function carryOn(over: Partial<CarryOn> = {}): CarryOn {
  return {
    renderer,
    adapter: fakeModel({ deltas: [{ kind: 'output', text: 'noted' }] }),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    ...over,
  }
}

async function markers(store: StorageDriver): Promise<unknown[]> {
  return (await readStream(store, { scope: 'conversation', ...SCOPE }))
    .filter((event) => event.type === 'run.status.changed')
    .map((event) => event.payload)
}

describe('ending a run a crash left open', () => {
  it('fails an unfinished call that honors its key, and does not run it again', async () => {
    const store = driver()
    await crashInTool(store, noteTool(true, true))
    const before = await runEvents(store)
    expect(reconcile(RUN, before).dangling.map((call) => call.reconciliation)).toStrictEqual([
      'retry',
    ])

    const conversation = await restarted(store)
    const recovered = await recoverRuns({ driver: store, conversation, context: RECOVERY })

    expect(recovered).toStrictEqual([
      {
        runId: RUN,
        action: 'ended',
        calls: [
          {
            toolCallId: NOTE_CALL.toolCallId,
            name: 'save_note',
            reconciliation: 'retry',
            action: 'failed',
          },
        ],
      },
    ])
    const after = await runEvents(store)
    expect(types(after.slice(before.length))).toStrictEqual([
      'run.recovered',
      'tool.call.failed',
      'step.failed',
      'run.failed',
    ])
    expect(after[before.length]?.causedBy).toBe(before.at(-1)?.id)
    expect(after[before.length]?.payload).toStrictEqual({
      action: 'ended',
      stepIndex: 0,
      calls: recovered[0]?.calls,
    })
    const failed = after[before.length + 1]
    expect(failed?.toolCallId).toBe(NOTE_CALL.toolCallId)
    expect(failed?.payload).toMatchObject({ name: 'save_note', code: PROCESS_ENDED })
    expect(after.at(-1)?.payload).toMatchObject({ code: PROCESS_ENDED })
    expect(reconcile(RUN, after)).toMatchObject({ finished: true })

    // The model reads why the call has no result, on the next turn.
    const head =
      conversation.head === undefined ? undefined : conversation.tree.nodes.get(conversation.head)
    expect(head).toMatchObject({ role: 'tool', toolCallId: NOTE_CALL.toolCallId, isError: true })
    expect(head?.parts[0]).toMatchObject({
      data: 'the process running save_note ended before its result was recorded, and it was not run again.',
    })
    expect((await markers(store)).at(-1)).toStrictEqual({ runId: RUN, status: 'finished' })
  })

  it('tells the model the outcome is unknown for a call that may have taken effect', async () => {
    const store = driver()
    await crashInTool(store, noteTool(true, false))
    const conversation = await restarted(store)

    const [recovered] = await recoverRuns({ driver: store, conversation, context: RECOVERY })

    expect(recovered?.calls[0]).toMatchObject({
      reconciliation: 'unknown-outcome',
      action: 'failed',
    })
    const head =
      conversation.head === undefined ? undefined : conversation.tree.nodes.get(conversation.head)
    expect(head?.parts[0]).toMatchObject({
      data:
        'the process running save_note ended before its result was recorded, so whether it' +
        ' took effect is not known. Check before trying it again.',
    })
  })

  it('ends a run whose read-only call never reached disk, with nothing to fail', async () => {
    const store = driver()
    await crashInTool(store, noteTool(false, false))
    const conversation = await restarted(store)
    const headBefore = conversation.head

    const [recovered] = await recoverRuns({ driver: store, conversation, context: RECOVERY })

    // A read-only call is not flushed before it runs, so the log never saw it
    // start. Nor did it see the model's answer: the message is on disk, and the
    // response event with its token counts was lost with the buffer. So the
    // request reads as one whose spend nobody measured. The run still ends,
    // and the renderer fills the missing result.
    expect(recovered).toMatchObject({ runId: RUN, action: 'ended', calls: [] })
    expect(recovered?.abandoned).toMatchObject({ stepIndex: 0 })
    expect(conversation.head).toBe(headBefore)
    expect(types(await runEvents(store)).slice(-4)).toStrictEqual([
      'run.recovered',
      'model.request.abandoned',
      'step.failed',
      'run.failed',
    ])
  })

  it('leaves the tool node out when the conversation moved on from the call', async () => {
    const store = driver()
    await crashInTool(store, noteTool(true, false))
    const conversation = await restarted(store)
    const moved = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: conversation.head,
      role: 'user',
      parts: [inlineText('never mind')],
    })
    if (!moved.ok) throw new Error('setup failed')

    const [recovered] = await recoverRuns({ driver: store, conversation, context: RECOVERY })

    expect(recovered).toMatchObject({ action: 'ended' })
    expect(conversation.head).toBe(moved.head)
    expect(types(await runEvents(store)).slice(-2)).toStrictEqual(['step.failed', 'run.failed'])
  })

  it('leaves a paused run and a finished run alone', async () => {
    const store = driver()
    const conversation = await asked(store)
    const clientTool: ToolDeclaration = { ...noteTool(true, false), clientSide: true }
    const paused = await runTurn(
      turn(store, conversation, { assembly: { budgetLimit: 100_000, tools: [clientTool] } }),
    )
    expect(paused.status).toBe('suspended')
    const done = await runTurn(
      turn(store, conversation, { runId: toRunId('run_done'), adapter: fakeModel({}) }),
    )
    expect(done.status).toBe('completed')

    const recovered = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
    })
    expect(recovered).toStrictEqual([])
  })

  it('writes nothing for a deleted conversation', async () => {
    const store = driver()
    await crashInTool(store, noteTool(true, true))
    const conversation = await restarted(store)
    Object.defineProperty(conversation, 'deleted', { value: true })
    expect(await recoverRuns({ driver: store, conversation, context: RECOVERY })).toStrictEqual([])
  })
})

describe('carrying on a run a crash left open', () => {
  it('runs a call that honors its key again, under the same key, and finishes the turn', async () => {
    const store = driver()
    const declaration = noteTool(true, true)
    const { seen: before } = await crashInTool(store, declaration)
    const seen: ToolContext[] = []
    const conversation = await restarted(store)

    const [recovered] = await recoverRuns({
      driver: store,
      conversation,
      context: RECOVERY,
      carryOn: carryOn({ tools: toolRegistry([answeringHandler(declaration, seen)]) }),
    })

    expect(recovered).toMatchObject({
      runId: RUN,
      action: 'carried-on',
      calls: [{ reconciliation: 'retry', action: 'rerun' }],
      result: { status: 'completed', runId: RUN },
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.idempotencyKey).toBe(before[0]?.idempotencyKey)
    const events = await runEvents(store)
    expect(events.find((event) => event.type === 'run.recovered')?.payload).toMatchObject({
      action: 'carried-on',
    })
    expect(types(events).slice(-3)).toStrictEqual([
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    expect([...conversation.tree.nodes.values()].map((node) => node.role)).toStrictEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ])
    expect((await markers(store)).slice(-2)).toStrictEqual([
      { runId: RUN, status: 'running' },
      { runId: RUN, status: 'finished' },
    ])
  })

  it('reruns a read-only call the log never saw start', async () => {
    const store = driver()
    const declaration = noteTool(false, false)
    await crashInTool(store, declaration)
    const seen: ToolContext[] = []

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({ tools: toolRegistry([answeringHandler(declaration, seen)]) }),
    })

    // The response event was lost with the buffer, so the request is closed as
    // spend nobody measured. The assistant message joined the tree after the
    // request went out, so it is the answer, and the run finishes its calls
    // without asking the model again for that step.
    expect(recovered).toMatchObject({
      action: 'carried-on',
      calls: [],
      abandoned: { stepIndex: 0 },
      result: { status: 'completed', stepCount: 2 },
    })
    expect(seen).toHaveLength(1)
  })

  it('hands a call with an unknown outcome to the host, and uses its result', async () => {
    const store = driver()
    const declaration = noteTool(true, false)
    await crashInTool(store, declaration)
    const seen: ToolContext[] = []
    const asks: Parameters<UnknownOutcomeHandler>[] = []
    const conversation = await restarted(store)

    const [recovered] = await recoverRuns({
      driver: store,
      conversation,
      context: RECOVERY,
      carryOn: carryOn({
        tools: toolRegistry([answeringHandler(declaration, seen)]),
        unknownOutcome: (call, runId) => {
          asks.push([call, runId])
          return { kind: 'result', result: { content: 'the note is already there' } }
        },
      }),
    })

    expect(asks).toHaveLength(1)
    expect(asks[0]?.[0]).toMatchObject({ name: 'save_note', reconciliation: 'unknown-outcome' })
    expect(asks[0]?.[1]).toBe(RUN)
    expect(seen).toStrictEqual([])
    expect(recovered).toMatchObject({
      calls: [{ action: 'answered' }],
      result: { status: 'completed' },
    })
    const completed = (await runEvents(store)).find((event) => event.type === 'tool.call.completed')
    expect(completed?.payload).toMatchObject({ isError: false, fulfilledBy: { kind: 'system' } })
    const tool = [...conversation.tree.nodes.values()].find((node) => node.role === 'tool')
    expect(tool?.parts[0]).toMatchObject({ data: 'the note is already there' })
    expect(tool?.isError).toBeUndefined()
  })

  it('runs an unknown-outcome call again when the host asks for a retry', async () => {
    const store = driver()
    const declaration = noteTool(true, false)
    await crashInTool(store, declaration)
    const seen: ToolContext[] = []

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({
        tools: toolRegistry([answeringHandler(declaration, seen)]),
        unknownOutcome: () => ({ kind: 'retry' }),
      }),
    })

    expect(seen).toHaveLength(1)
    expect(recovered).toMatchObject({
      calls: [{ action: 'rerun' }],
      result: { status: 'completed' },
    })
  })

  it('fails an unknown-outcome call when the host has no handler, and still finishes', async () => {
    const store = driver()
    const declaration = noteTool(true, false)
    await crashInTool(store, declaration)
    const seen: ToolContext[] = []
    const adapter = fakeModel({ deltas: [{ kind: 'output', text: 'I could not tell' }] })
    const conversation = await restarted(store)

    const [recovered] = await recoverRuns({
      driver: store,
      conversation,
      context: RECOVERY,
      carryOn: carryOn({
        adapter,
        tools: toolRegistry([answeringHandler(declaration, seen)]),
      }),
    })

    expect(seen).toStrictEqual([])
    expect(recovered).toMatchObject({
      calls: [{ action: 'failed' }],
      result: { status: 'completed' },
    })
    const tool = [...conversation.tree.nodes.values()].find((node) => node.role === 'tool')
    expect(tool).toMatchObject({ isError: true })
    expect(adapter.sent).toHaveLength(1)
  })

  it.each([
    {
      outcome: 'completed',
      stage: (run: RunWriter, refs: StageRefs) =>
        run.stage(
          'tool.call.completed',
          {
            name: 'save_note',
            result: inlineText('saved earlier', ['tool-io']),
            isError: false,
            durationMs: 3,
            fulfilledBy: { kind: 'tool' },
          },
          refs,
        ),
      node: { data: 'saved earlier', isError: undefined },
    },
    {
      outcome: 'failed',
      stage: (run: RunWriter, refs: StageRefs) =>
        run.stage(
          'tool.call.failed',
          { name: 'save_note', code: 'disk-full', message: 'the disk is full', durationMs: 3 },
          refs,
        ),
      node: { data: 'the disk is full', isError: true },
    },
  ])(
    'uses an outcome the log already holds for a call whose result node was lost ($outcome)',
    async ({ stage, node }) => {
      const store = driver()
      const conversation = await asked(store)
      const stepRefs = { stepId: stepId('step_a') }
      const run = await openRun(store, conversation, USER, { runId: RUN })
      run.stage('run.started', { runKind: 'conversation' })
      run.stage('step.started', { stepIndex: 0 }, stepRefs)
      run.stage(
        'model.request.started',
        { providerId: 'fake', model: 'fake-1', renderedBytes: 9 },
        stepRefs,
      )
      run.stage(
        'model.response.completed',
        {
          stopReason: 'tool-use',
          usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: {} },
          deltaCount: 0,
        },
        stepRefs,
      )
      await run.recordStatus('running')
      const appended = await run.appendMessage(
        { role: 'assistant', parts: [], toolCalls: [NOTE_CALL] },
        conversation.head,
      )
      if (!appended.ok) throw new Error('setup failed')
      const callRefs = { ...stepRefs, toolCallId: NOTE_CALL.toolCallId }
      run.stage(
        'tool.call.started',
        {
          name: 'save_note',
          idempotencyKey: 'key_1',
          effectful: true,
          honorsIdempotencyKey: false,
        },
        callRefs,
      )
      // The outcome reached disk, and the process died before its node did.
      stage(run, callRefs)
      await run.flushThrough(run.bufferedSeq)

      const seen: ToolContext[] = []
      const asks: unknown[] = []
      const restartedConversation = await restarted(store)
      const [recovered] = await recoverRuns({
        driver: store,
        conversation: restartedConversation,
        context: RECOVERY,
        carryOn: carryOn({
          tools: toolRegistry([answeringHandler(noteTool(true, false), seen)]),
          unknownOutcome: (call) => {
            asks.push(call)
            return { kind: 'retry' }
          },
        }),
      })

      expect(recovered).toMatchObject({
        action: 'carried-on',
        calls: [],
        result: { status: 'completed' },
      })
      expect(seen).toStrictEqual([])
      expect(asks).toStrictEqual([])
      const tool = [...restartedConversation.tree.nodes.values()].find((n) => n.role === 'tool')
      expect(tool?.parts[0]).toMatchObject({ data: node.data })
      expect(tool?.isError).toBe(node.isError)
    },
  )

  it('asks the model again when the crash took its answer, after closing the request', async () => {
    const store = driver()
    await crashInRequest(store)
    const adapter = fakeModel({ deltas: [{ kind: 'output', text: 'noted' }] })

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({ adapter }),
    })

    expect(recovered).toMatchObject({
      action: 'carried-on',
      abandoned: { runId: RUN, stepIndex: 0 },
      result: { status: 'completed', stepCount: 2 },
    })
    expect(adapter.sent).toHaveLength(1)
    const events = await runEvents(store)
    const after = types(events).slice(types(events).indexOf('run.recovered'))
    expect(after.slice(0, 4)).toStrictEqual([
      'run.recovered',
      'model.request.abandoned',
      'step.failed',
      'step.started',
    ])
    expect(events.find((event) => event.type === 'step.failed')?.payload).toMatchObject({
      code: 'request-abandoned',
      stepIndex: 0,
    })
  })

  it('does not count the time the process lay dead against the turn limit', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { reached, reach } = signal()
    // The crashed process's clock reads an hour ago, so the run has been dead
    // for an hour by the time recovery runs.
    const anHourAgo = Date.now() - 3_600_000
    void runTurn(
      turn(store, conversation, { adapter: hangingAdapter(reach), now: () => anHourAgo }),
    )
    await reached

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({ assembly: { budgetLimit: 100_000, turnTimeoutMs: 60_000 } }),
    })

    expect(recovered?.result).toMatchObject({ status: 'completed' })
  })

  it('ends a run whose answer is already on the conversation', async () => {
    const store = driver()
    const conversation = await asked(store)
    // The answer reached disk, and the process died before `run.completed` did.
    const run = await openRun(store, conversation, USER, { runId: RUN })
    run.stage('run.started', { runKind: 'conversation' })
    run.stage('step.started', { stepIndex: 0 })
    await run.flushThrough(run.bufferedSeq)
    await run.recordStatus('running')
    const answered = await run.appendMessage(
      { role: 'assistant', parts: [inlineText('noted')] },
      conversation.head,
    )
    if (!answered.ok) throw new Error('setup failed')
    const adapter = fakeModel({})

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({ adapter }),
    })

    expect(recovered).toMatchObject({ action: 'ended' })
    expect(adapter.sent).toHaveLength(0)
  })

  it('ends a sub-run, and carries on only the run the conversation follows', async () => {
    const store = driver()
    const conversation = await asked(store)
    const child = await openRun(store, conversation, USER, { parentRunId: RUN })
    child.stage('run.started', { runKind: 'conversation' })
    child.stage('step.started', { stepIndex: 0 })
    await child.flushThrough(child.bufferedSeq)

    const recovered = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn(),
    })

    expect(recovered).toStrictEqual([
      { runId: child.runId, parentRunId: RUN, action: 'ended', calls: [] },
    ])
  })

  it('ends an older run left open, and carries on the one the conversation follows', async () => {
    const store = driver()
    const conversation = await asked(store)
    const older = await openRun(store, conversation, USER, { runId: toRunId('run_older') })
    older.stage('run.started', { runKind: 'conversation' })
    older.stage('step.started', { stepIndex: 0 })
    await older.flushThrough(older.bufferedSeq)
    await older.recordStatus('running')
    const { reached, reach } = signal()
    void runTurn(turn(store, conversation, { adapter: hangingAdapter(reach) }))
    await reached

    const recovered = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn(),
    })

    expect(recovered.map(({ runId, action }) => ({ runId, action }))).toStrictEqual([
      { runId: 'run_older', action: 'ended' },
      { runId: RUN, action: 'carried-on' },
    ])
    expect(recovered[1]?.result).toMatchObject({ status: 'completed' })
  })

  it('ends a run of another agent instead of carrying it on', async () => {
    const store = driver()
    const conversation = await asked(store, 'notes')
    await crashInToolOn(store, conversation)
    const adapter = fakeModel({})

    const [recovered] = await recoverRuns({
      driver: store,
      conversation: await restarted(store),
      context: RECOVERY,
      carryOn: carryOn({ adapter, agent: 'weather' }),
    })

    expect(recovered).toMatchObject({ action: 'ended' })
    expect(adapter.sent).toHaveLength(0)
  })
})

/** Like `crashInTool`, on a conversation the test already opened. */
async function crashInToolOn(
  store: StorageDriver,
  conversation: ConversationWriter,
): Promise<void> {
  const { reached, reach } = signal()
  void runTurn(
    turn(store, conversation, {
      tools: toolRegistry([hangingHandler(noteTool(true, true), [], reach)]),
    }),
  )
  await reached
}
