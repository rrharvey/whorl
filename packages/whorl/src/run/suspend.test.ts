/**
 * Suspension and resume: stage 4 pass 2.
 *
 * A client-side tool has no handler here on purpose. `runTurn` suspends
 * instead of running it — `tool.call.started` and `run.paused` both flush
 * before the call returns, so the process really could exit here — and
 * `resumeTurn` is the only way the run moves again.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type NodeId,
  type RunId,
  type ToolCallId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import type { ToolCall } from '../conversation/index.js'
import { toolRegistry, type ToolDeclaration } from '../tools/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { TOOL_CALL_EXPIRED } from './events.js'
import { expireSuspension, findExpiredSuspensions, type SuspensionWait } from './expire.js'
import { fakeModel } from './fake-model.js'
import { CONVERSATION_DELETED, runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import { resumeTurn } from './resume-turn.js'
import type { ProviderRequest, RenderInput, Renderer, ModelSettings } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_suspend'),
}

/** Any 32 bytes will do here; nothing in these tests reads the hash back. */
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 64 }
const NOW = 1_770_000_000_000

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({ model: input.model, blocks: input.blocks.length }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      modelSettings: input.modelSettings,
    }
  },
}

const APPROVE_CALL = {
  toolCallId: toolCallId('call_approve'),
  name: 'approve',
  arguments: inlineText('{}', ['tool-io'], 'application/json'),
}

const CLIENT_TOOL: ToolDeclaration = {
  name: 'approve',
  description: 'Waits for a human to click a button',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: false,
  clientSide: true,
}

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return store
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

/** A fresh conversation with one user message in it. */
async function asked(
  store: StorageDriver,
): Promise<{ conversation: ConversationWriter; userHead: NodeId }> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('please approve this')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { conversation, userHead: sent.head }
}

function baseRequest(
  store: StorageDriver,
  conversation: ConversationWriter,
  over: Partial<TurnRequest> = {},
): TurnRequest {
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer: jsonRenderer,
    adapter: fakeModel({ toolCalls: [APPROVE_CALL] }),
    model: 'fake-1',
    modelSettings: MODEL_SETTINGS,
    assembly: { budgetLimit: 100_000, tools: [CLIENT_TOOL] },
    now: () => NOW,
    ...over,
  }
}

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

async function runEvents(store: StorageDriver, runId: RunId): Promise<readonly DurableEvent[]> {
  return readStream(store, { scope: 'run', ...SCOPE, runId })
}

describe('suspending on a client-side tool', () => {
  it('flushes the intent and run.paused, and stops before running anything', async () => {
    const store = driver()
    const { conversation, userHead } = await asked(store)

    const result = await runTurn(baseRequest(store, conversation))

    if (result.status !== 'suspended')
      throw new Error(`expected a suspension: ${JSON.stringify(result)}`)
    const suspended = result
    expect(suspended.toolCallId).toBe(APPROVE_CALL.toolCallId)

    const events = await runEvents(store, suspended.runId)
    expect(types(events)).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'tool.call.requested',
      'tool.call.started',
      'run.paused',
    ])

    const paused = events.find((event) => event.type === 'run.paused')
    expect(paused?.payload).toMatchObject({ stepIndex: 0, head: suspended.head })
    expect(paused?.toolCallId).toBe(APPROVE_CALL.toolCallId)

    // No tool node yet — the client has not answered, and the assistant
    // message is the only thing that moved the head. The markers say the run
    // started and then paused.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual([
      'message.appended',
      'run.status.changed',
      'message.appended',
      'run.status.changed',
    ])
    // The paused marker names the run and the call it is waiting on — that
    // pair is how a fresh client finds a run it never started.
    const markers = (await readStream(store, conversation.stream)).filter(
      (event) => event.type === 'run.status.changed',
    )
    expect(markers.at(-1)?.payload).toStrictEqual({
      runId: suspended.runId,
      status: 'paused',
      toolCallId: APPROVE_CALL.toolCallId,
      waitingFor: 'result',
    })
    expect(conversation.head).toBe(suspended.head)
    expect(suspended.head).not.toBe(userHead)
  })

  it('denies a name nothing declared, without suspending', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const adapter = fakeModel([
      {
        toolCalls: [
          { toolCallId: toolCallId('call_x'), name: 'ghost', arguments: inlineText('{}') },
        ],
      },
      {},
    ])
    const result = await runTurn(
      baseRequest(store, conversation, { adapter, assembly: { budgetLimit: 100_000 } }),
    )

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result.runId)
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({ code: 'unknown-tool' })
  })

  it('denies a declared tool with no registered handler and no clientSide flag', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const unregistered: ToolDeclaration = {
      name: 'ghost',
      description: 'declared and forgotten',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: false,
    }
    const adapter = fakeModel([
      {
        toolCalls: [
          { toolCallId: toolCallId('call_x'), name: 'ghost', arguments: inlineText('{}') },
        ],
      },
      {},
    ])
    const result = await runTurn(
      baseRequest(store, conversation, {
        adapter,
        assembly: { budgetLimit: 100_000, tools: [unregistered] },
      }),
    )

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result.runId)
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({ code: 'unregistered-tool' })
  })
})

describe('resuming a suspended run', () => {
  async function suspend(store: StorageDriver, conversation: ConversationWriter, script?: object) {
    const adapter = fakeModel(
      script ? [{ toolCalls: [APPROVE_CALL] }, script] : { toolCalls: [APPROVE_CALL] },
    )
    const result = await runTurn(baseRequest(store, conversation, { adapter }))
    if (result.status !== 'suspended') throw new Error(`setup failed: ${JSON.stringify(result)}`)
    return { result, adapter }
  }

  it('refuses when the conversation was deleted while the run was suspended', async () => {
    // Everything else resume validates comes off the run stream, which says
    // nothing about whether the conversation still exists. Without its own
    // check, a resume would open the run stream again and write to a
    // conversation whose bytes are on their way out.
    const store = driver()
    const { conversation } = await asked(store)
    const { result: suspended, adapter } = await suspend(store, conversation, {
      deltas: [{ kind: 'output', text: 'done' }],
    })
    await conversation.markDeleted({ ...USER, reason: 'user-request' })

    const before = (await runEvents(store, suspended.runId)).length
    const resumed = await resumeTurn({
      ...baseRequest(store, conversation, { adapter }),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'approved by the human' },
      now: () => NOW + 1_000,
    })

    expect(resumed).toMatchObject({ status: 'failed', code: CONVERSATION_DELETED })
    // Refused before anything opened, so the run stream is untouched — no new
    // epoch, and not one more event on it.
    expect(await runEvents(store, suspended.runId)).toHaveLength(before)
  })

  it('completes the step and continues to the next one', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const { result: suspended, adapter } = await suspend(store, conversation, {
      deltas: [{ kind: 'output', text: 'done' }],
    })

    const resumed = await resumeTurn({
      ...baseRequest(store, conversation, { adapter }),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'approved by the human' },
      now: () => NOW + 1_000,
    })

    expect(resumed.status).toBe('completed')
    if (resumed.status !== 'completed') throw new Error(`resume failed: ${JSON.stringify(resumed)}`)
    expect(resumed.stepCount).toBe(2)

    const events = await runEvents(store, suspended.runId)
    expect(types(events)).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'tool.call.requested',
      'tool.call.started',
      'run.paused',
      'tool.call.completed',
      'step.completed',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    const completed = events.find((event) => event.type === 'tool.call.completed')
    expect(completed?.payload).toMatchObject({
      isError: false,
      fulfilledBy: { kind: 'client' },
    })

    // user, assistant (with the call), the tool result, the final answer —
    // with status markers tracing running → paused → running → finished.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual([
      'message.appended',
      'run.status.changed',
      'message.appended',
      'run.status.changed',
      'run.status.changed',
      'message.appended',
      'message.appended',
      'run.status.changed',
    ])
  })

  it('ends the run on a client result that carries an answer, with no second model call', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const { result: suspended, adapter } = await suspend(store, conversation, {
      deltas: [{ kind: 'output', text: 'never asked for' }],
    })

    const resumed = await resumeTurn({
      ...baseRequest(store, conversation, { adapter }),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'declined', endTurn: { text: 'Nothing was approved.' } },
      now: () => NOW + 1_000,
    })
    if (resumed.status !== 'completed') throw new Error(`resume failed: ${JSON.stringify(resumed)}`)

    expect(adapter.sent).toHaveLength(1)
    expect(resumed.stepCount).toBe(1)
    expect(resumed.endedBy).toBe(APPROVE_CALL.toolCallId)
    // The response handed back is the one that asked for the call, rebuilt
    // from the log, because the process that received it may be gone.
    expect(resumed.response.toolCalls?.map((call) => call.toolCallId)).toStrictEqual([
      APPROVE_CALL.toolCallId,
    ])
    expect(resumed.response.stopReason).toBe('tool-use')

    const events = await runEvents(store, suspended.runId)
    expect(types(events).slice(-4)).toStrictEqual([
      'run.paused',
      'tool.call.completed',
      'step.completed',
      'run.completed',
    ])
    expect(events.at(-1)?.payload).toStrictEqual({ stepCount: 1, endedBy: 'call_approve' })
    expect(conversation.tree.nodes.get(resumed.head)).toMatchObject({
      role: 'assistant',
      fromToolCall: 'call_approve',
      parts: [{ data: 'Nothing was approved.' }],
    })
  })

  it('ends the run with the answer a call earlier in the paused step offered', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const local: ToolCall = {
      toolCallId: toolCallId('call_local'),
      name: 'lookup',
      arguments: inlineText('{}', ['tool-io'], 'application/json'),
    }
    const tools = toolRegistry([
      {
        declaration: {
          name: 'lookup',
          description: 'Finds nothing',
          inputSchema: { type: 'object' },
          schemaVersion: '1',
          effectful: false,
        },
        run: () => ({ content: 'no match', endTurn: { text: 'I found nothing.' } }),
      },
    ])
    const adapter = fakeModel([{ toolCalls: [local, APPROVE_CALL] }, {}])
    const suspended = await runTurn(baseRequest(store, conversation, { adapter, tools }))
    if (suspended.status !== 'suspended') throw new Error('setup failed')

    const resumed = await resumeTurn({
      ...baseRequest(store, conversation, { adapter, tools }),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'approved', endTurn: { text: 'Approved.' } },
      now: () => NOW + 1_000,
    })
    if (resumed.status !== 'completed') throw new Error(`resume failed: ${JSON.stringify(resumed)}`)

    expect(adapter.sent).toHaveLength(1)
    expect(resumed.endedBy).toBe('call_local')
    expect(conversation.tree.nodes.get(resumed.head)?.parts[0]).toMatchObject({
      data: 'I found nothing.',
    })
  })

  it('rejects a stale head as belonging to an abandoned branch', async () => {
    const store = driver()
    const { conversation, userHead } = await asked(store)
    const { result: suspended } = await suspend(store, conversation)

    // The user forked while the run was suspended: the pointer moves away
    // from the head `run.paused` recorded.
    const moved = await conversation.movePath({
      ...USER,
      expectedHeadNodeId: suspended.head,
      toNodeId: userHead,
    })
    expect(moved.ok).toBe(true)

    const resumed = await resumeTurn({
      ...baseRequest(store, conversation),
      runId: suspended.runId,
      toolCallId: suspended.toolCallId,
      result: { content: 'approved by the human' },
      now: () => NOW + 1_000,
    })

    expect(resumed.status).toBe('failed')
    if (resumed.status !== 'failed') throw new Error('expected a rejection')
    expect(resumed.code).toBe('stale-head')

    const events = await runEvents(store, suspended.runId)
    expect(types(events).slice(-2)).toStrictEqual(['step.failed', 'run.failed'])
  })

  it('expires a call that waited past its timeout, and never asks for the result', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const shortTimeout: ToolDeclaration = { ...CLIENT_TOOL, suspensionTimeoutMs: 1_000 }
    const adapter = fakeModel({ toolCalls: [APPROVE_CALL] })
    const result = await runTurn(
      baseRequest(store, conversation, {
        adapter,
        assembly: { budgetLimit: 100_000, tools: [shortTimeout] },
      }),
    )
    if (result.status !== 'suspended') throw new Error('setup failed')

    const resumed = await resumeTurn({
      ...baseRequest(store, conversation, {
        assembly: { budgetLimit: 100_000, tools: [shortTimeout] },
      }),
      runId: result.runId,
      toolCallId: result.toolCallId,
      result: { content: 'too late' },
      now: () => NOW + 2_000,
    })

    expect(resumed.status).toBe('failed')
    if (resumed.status !== 'failed') throw new Error('expected a rejection')
    expect(resumed.code).toBe('expired')

    // The run is over, and its own stream is the only place that says so —
    // everything that asks for a run's state reads this stream and would never
    // meet a conversation-scoped event.
    const events = await runEvents(store, result.runId)
    expect(types(events).slice(-2)).toStrictEqual(['step.failed', 'run.failed'])
    expect(events.at(-1)?.payload).toMatchObject({ code: 'suspension-expired' })

    const expired = (await readStream(store, conversation.stream)).find(
      (event) => event.type === 'tool.call.expired',
    )
    expect(expired?.payload).toMatchObject({
      name: 'approve',
      waitedMs: 2_000,
      timeoutMs: 1_000,
    })
  })

  it('reports an expired run as finished and no longer paused', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    const shortTimeout: ToolDeclaration = { ...CLIENT_TOOL, suspensionTimeoutMs: 1_000 }
    const assembly = { budgetLimit: 100_000, tools: [shortTimeout] }
    const result = await runTurn(
      baseRequest(store, conversation, {
        adapter: fakeModel({ toolCalls: [APPROVE_CALL] }),
        assembly,
      }),
    )
    if (result.status !== 'suspended') throw new Error('setup failed')

    const expire = async (): Promise<TurnResult> =>
      resumeTurn({
        ...baseRequest(store, conversation, { assembly }),
        runId: result.runId,
        toolCallId: result.toolCallId,
        result: { content: 'too late' },
        now: () => NOW + 2_000,
      })

    expect((await expire()).status).toBe('failed')

    // What a client polling for the run's state now sees. Before the run
    // stream carried the outcome this said "still paused on that call", so a
    // client would keep offering a result nothing would ever take.
    const state = reconcile(result.runId, await runEvents(store, result.runId))
    expect(state.finished).toBe(true)
    expect(state.pausedToolCallId).toBeUndefined()

    // And a second attempt is turned away as not-paused rather than expiring
    // the same call twice. Nothing checks for a duplicate — there is simply no
    // suspension left to find.
    const again = await expire()
    if (again.status !== 'failed') throw new Error('expected a rejection')
    expect(again.code).toBe('not-paused')

    const expiries = (await readStream(store, conversation.stream)).filter(
      (event) => event.type === 'tool.call.expired',
    )
    expect(expiries).toHaveLength(1)
  })
})

describe('sweeping for suspensions nobody answered', () => {
  const shortTimeout: ToolDeclaration = { ...CLIENT_TOOL, suspensionTimeoutMs: 1_000 }
  const assembly = { budgetLimit: 100_000, tools: [shortTimeout] }

  async function suspended(
    store: StorageDriver,
  ): Promise<{ conversation: ConversationWriter; runId: RunId; toolCallId: ToolCallId }> {
    const { conversation } = await asked(store)
    const result = await runTurn(
      baseRequest(store, conversation, {
        adapter: fakeModel({ toolCalls: [APPROVE_CALL] }),
        assembly,
      }),
    )
    if (result.status !== 'suspended') throw new Error('setup failed')
    return { conversation, runId: result.runId, toolCallId: result.toolCallId }
  }

  const sweep = (store: StorageDriver, at: number): Promise<readonly SuspensionWait[]> =>
    findExpiredSuspensions({
      driver: store,
      scope: SCOPE,
      tools: [shortTimeout],
      now: () => at,
    })

  it('finds nothing while the call is still within its deadline', async () => {
    const store = driver()
    await suspended(store)

    expect(await sweep(store, NOW + 500)).toStrictEqual([])
  })

  it('finds the call once it is past, with what it waited and against what', async () => {
    const store = driver()
    const { runId, toolCallId: call } = await suspended(store)

    const found = await sweep(store, NOW + 2_000)

    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      runId,
      toolCallId: call,
      name: 'approve',
      waitedMs: 2_000,
      timeoutMs: 1_000,
    })
  })

  it('expires what it found through a writer the caller already holds', async () => {
    const store = driver()
    const { conversation, runId } = await suspended(store)
    const [found] = await sweep(store, NOW + 2_000)
    if (found === undefined) throw new Error('expected an expired call')

    // The conversation writer opened at setup is still the one being used —
    // nothing here opens a second one, which would fence the first.
    await expireSuspension({
      driver: store,
      conversation,
      expired: found,
      context: USER,
    })

    const events = await readStream(store, {
      scope: 'run',
      tenantId: SCOPE.tenantId,
      conversationId: SCOPE.conversationId,
      runId,
    })
    expect(types(events).slice(-2)).toStrictEqual(['step.failed', 'run.failed'])
    expect(reconcile(runId, events).finished).toBe(true)

    // The expiry names its call on the envelope, so a client can tell which
    // pending call gave up.
    const onConversation = await readStream(store, {
      scope: 'conversation',
      tenantId: SCOPE.tenantId,
      conversationId: SCOPE.conversationId,
    })
    const expiry = onConversation.find((event) => event.type === TOOL_CALL_EXPIRED)
    expect(expiry?.toolCallId).toBe(found.toolCallId)
  })

  it('does not find the same call again once it has been expired', async () => {
    const store = driver()
    const { conversation } = await suspended(store)
    const [found] = await sweep(store, NOW + 2_000)
    if (found === undefined) throw new Error('expected an expired call')
    await expireSuspension({ driver: store, conversation, expired: found, context: USER })

    // The property that lets a host ask on a timer: asking again writes
    // nothing, because there is no suspension left to find.
    expect(await sweep(store, NOW + 10_000)).toStrictEqual([])
  })

  it('leaves a conversation whose runs all finished alone', async () => {
    const store = driver()
    const { conversation } = await asked(store)
    await runTurn(baseRequest(store, conversation, { adapter: fakeModel({}) }))

    expect(await sweep(store, NOW + 10_000)).toStrictEqual([])
  })
})
