/**
 * What the host's code says it is doing while a turn runs it.
 *
 * Each test runs a real turn over SQLite with a scripted model, and collects
 * what the run hands its transient sink.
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
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type JsonValue,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { toolRegistry, type ToolDeclaration, type ToolHandler } from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { RUN_PROGRESS, type RunProgress, type TransientRunEvent } from './events.js'
import { fakeModel } from './fake-model.js'
import { type Guardrail, type GuardrailInput } from './guardrail.js'
import { proposalHookRegistry, type ProposalHook } from './hook.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import type { Renderer } from './render.js'
import { resolverRegistry, type Resolver } from './resolver.js'
import { resumeTurn } from './resume-turn.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render: (input) => ({
    providerId: 'fake',
    model: input.model,
    rendererVersion: 'fake/json@1',
    body: new TextEncoder().encode(JSON.stringify({ blocks: input.blocks.length })),
    modelSettings: input.modelSettings,
  }),
}

const SEARCH: ToolDeclaration = {
  name: 'search',
  description: 'Searches the notes',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
}

function call(id: string): ToolCall {
  return {
    toolCallId: toolCallId(id),
    name: 'search',
    arguments: inlineText('{}', ['tool-io'], 'application/json'),
  }
}

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function setUp(
  handler: ToolHandler,
  over: Partial<TurnRequest> & { readonly calls?: readonly ToolCall[] } = {},
): Promise<{
  request: TurnRequest
  sent: TransientRunEvent[]
  conversation: ConversationWriter
}> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
  })
  const asked = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('find my notes on tides')],
  })
  if (!asked.ok) throw new Error('setup failed')
  const sent: TransientRunEvent[] = []
  const { calls = [call('call_1')], ...rest } = over
  return {
    sent,
    conversation,
    request: {
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system', causedBy: asked.eventId },
      renderer: jsonRenderer,
      adapter: fakeModel([{ toolCalls: calls }, {}]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      tools: toolRegistry([handler]),
      sink: (event) => sent.push(event),
      ...rest,
    },
  }
}

async function take(
  handler: ToolHandler,
  over: Parameters<typeof setUp>[1] = {},
): Promise<{ progress: RunProgress[]; events: readonly DurableEvent[] }> {
  const { request, sent } = await setUp(handler, over)
  const result = await runTurn(request)
  expect(result.status).toBe('completed')
  const events = await readStream(request.driver, {
    scope: 'run',
    ...SCOPE,
    runId: result.runId,
  })
  return { progress: progressOf(sent), events }
}

function progressOf(sent: readonly TransientRunEvent[]): RunProgress[] {
  return sent.filter((event) => event.type === RUN_PROGRESS)
}

function payloadOf(events: readonly DurableEvent[], type: string): unknown {
  return events.find((event) => event.type === type)?.payload
}

describe('progress from a tool', () => {
  it('reaches the sink while the call runs, counted from 0, and never the log', async () => {
    const { progress, events } = await take({
      declaration: SEARCH,
      run: (_args, context) => {
        context.progress({ phase: 'searching' })
        context.progress('reading')
        return { content: 'two notes' }
      },
    })

    expect(progress.map((event) => event.payload)).toStrictEqual([
      { index: 0, data: { phase: 'searching' } },
      { index: 1, data: 'reading' },
    ])
    const started = events.find((event) => event.type === 'tool.call.started')
    expect(progress[0]).toMatchObject({
      durability: 'transient',
      initiator: 'system',
      runId: started?.runId,
      stepId: started?.stepId,
      toolCallId: 'call_1',
      v: 1,
    })
    expect(progress[0]).not.toHaveProperty('seq')
    expect(events.map((event) => event.type)).not.toContain(RUN_PROGRESS)
    // No gap either: progress took no number.
    expect(events.map((event) => event.seq)).toStrictEqual(events.map((_event, index) => index + 1))
  })

  it('counts across the run when calls run at once, and names each call', async () => {
    let arrived = 0
    const both = Promise.withResolvers<void>()
    const { progress } = await take(
      {
        declaration: { ...SEARCH, effectful: false, concurrent: true },
        run: async (_args, context) => {
          context.progress('first')
          arrived += 1
          if (arrived === 2) both.resolve()
          await both.promise
          context.progress('second')
          return { content: 'done' }
        },
      },
      { calls: [call('call_1'), call('call_2')] },
    )

    expect(
      progress.map((event) => [event.toolCallId, event.payload.index, event.payload.data]),
    ).toStrictEqual([
      ['call_1', 0, 'first'],
      ['call_2', 1, 'first'],
      ['call_1', 2, 'second'],
      ['call_2', 3, 'second'],
    ])
  })

  it('sends a copy, so a handler can go on changing its object', async () => {
    const { progress } = await take({
      declaration: SEARCH,
      run: (_args, context) => {
        const state = { done: 1 }
        context.progress(state)
        state.done = 2
        return { content: 'done' }
      },
    })
    expect(progress[0]?.payload.data).toStrictEqual({ done: 1 })
  })

  it('takes 4,096 bytes of JSON and throws over that, counting bytes and not characters', async () => {
    const errors: unknown[] = []
    const { progress } = await take({
      declaration: SEARCH,
      run: (_args, context) => {
        // Two quotes, and é is two bytes.
        context.progress('é'.repeat(2047))
        try {
          context.progress('é'.repeat(2048))
        } catch (error) {
          errors.push(error)
        }
        context.progress('still open')
        return { content: 'done' }
      },
    })
    expect(errors).toStrictEqual([
      new RangeError('progress is 4098 bytes of JSON, over the limit of 4096'),
    ])
    // The refused one took no number.
    expect(progress.map((event) => event.payload.index)).toStrictEqual([0, 1])
  })

  it('fails the call when the handler lets the throw through', async () => {
    const { progress, events } = await take({
      declaration: SEARCH,
      run: (_args, context) => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what untyped code can pass
        context.progress(undefined as unknown as JsonValue)
        return { content: 'done' }
      },
    })
    expect(progress).toStrictEqual([])
    expect(payloadOf(events, 'tool.call.failed')).toMatchObject({
      code: 'tool-failed',
      message: 'progress must be a JSON value',
    })
  })

  it('does nothing once the call has ended', async () => {
    let late: ((data: JsonValue) => void) | undefined
    const { progress } = await take({
      declaration: SEARCH,
      run: (_args, context) => {
        late = context.progress
        return { content: 'done' }
      },
    })
    expect(progress).toStrictEqual([])
    const { request, sent } = await setUp({
      declaration: SEARCH,
      timeoutMs: 5,
      // Ignores its signal, so it outlives its call.
      run: async (_args, context) => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        context.progress('too late')
        return { content: 'done' }
      },
    })
    await runTurn(request)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(progressOf(sent)).toStrictEqual([])
    expect(() => late?.('x'.repeat(5000))).not.toThrow()
  })

  it('is sent by a call a person approved, and not by the check before it', async () => {
    const { request, sent, conversation } = await setUp({
      declaration: SEARCH,
      needsApproval: (_args, context) => {
        context.progress('checking')
        return true
      },
      run: (_args, context) => {
        context.progress('searching')
        return { content: 'done' }
      },
    })
    const paused = await runTurn(request)
    expect(paused.status).toBe('suspended')
    expect(progressOf(sent)).toStrictEqual([])

    await resumeTurn({
      ...request,
      conversation,
      adapter: fakeModel([{}]),
      runId: paused.runId,
      toolCallId: toolCallId('call_1'),
      decision: { approved: true },
    })
    expect(progressOf(sent).map((event) => event.payload.data)).toStrictEqual(['searching'])
  })

  it('is not sent on a replay, which runs no handler', async () => {
    const { progress } = await take(
      {
        declaration: SEARCH,
        run: (_args, context) => {
          context.progress('searching')
          return { content: 'done' }
        },
      },
      {
        fulfiller: {
          fulfil: () => Promise.resolve({ kind: 'result', result: { content: 'recorded' } }),
        },
      },
    )
    expect(progress).toStrictEqual([])
  })

  it('does not fail the call when the sink throws', async () => {
    const { events } = await take(
      {
        declaration: SEARCH,
        run: (_args, context) => {
          context.progress('searching')
          return { content: 'done' }
        },
      },
      {
        sink: () => {
          throw new Error('the client went away')
        },
      },
    )
    expect(payloadOf(events, 'tool.call.completed')).toMatchObject({ isError: false })
  })
})

const PLAIN: ToolHandler = { declaration: SEARCH, run: () => ({ content: 'two notes' }) }

/** What each report said, and what it was about. */
function about(progress: readonly RunProgress[]): unknown[] {
  return progress.map(({ payload, toolCallId: callId }) => [payload.index, payload.data, callId])
}

const hooks = (run: ProposalHook['run'], over: Partial<ProposalHook> = {}) => ({
  hooks: proposalHookRegistry([{ id: 'load-notes', version: '1', run, ...over }]),
})

const tooMuch: ProposalHook['run'] = async ({ progress: send }) => send('x'.repeat(5000))

describe('progress from a hook', () => {
  it('is sent for its step, naming no tool call, and never logged', async () => {
    const { progress, events } = await take(
      PLAIN,
      hooks(async ({ progress: send, stepIndex }) => send({ loading: stepIndex })),
    )
    expect(about(progress)).toStrictEqual([
      [0, { loading: 0 }, undefined],
      [1, { loading: 1 }, undefined],
    ])
    const steps = events.filter((event) => event.type === 'step.started')
    expect(progress.map((event) => event.stepId)).toStrictEqual(steps.map((event) => event.stepId))
    expect(progress[0]).toMatchObject({ durability: 'transient', initiator: 'system' })
    expect(events.map((event) => event.type)).not.toContain(RUN_PROGRESS)
  })

  it('stops when the hook ends', async () => {
    let late: ((data: JsonValue) => void) | undefined
    const { progress } = await take(PLAIN, {
      ...hooks(async (context) => {
        late?.('from the hook before')
        late = context.progress
      }),
    })
    late?.('after the turn')
    expect(progress).toStrictEqual([])
  })

  it('over the limit throws in the hook, which fails the step unless it is best effort', async () => {
    const { request } = await setUp(PLAIN, hooks(tooMuch))
    expect(await runTurn(request)).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('progress is 5002 bytes'),
    })
    await take(PLAIN, hooks(tooMuch, { bestEffort: true }))
  })
})

const guard = (over: Partial<Guardrail> = {}): Guardrail => ({
  id: 'links',
  version: '1',
  check: ({ progress, subject }) => {
    progress(`checking the ${subject}`)
    return { verdict: 'allow' }
  },
  ...over,
})

describe('progress from a reply check', () => {
  it('is sent while the check reads a reply, and stops when it ends', async () => {
    let late: GuardrailInput['progress'] | undefined
    const { progress } = await take(PLAIN, {
      adapter: fakeModel([{}]),
      guardrails: [
        guard({
          check: async (input) => {
            late = input.progress
            input.progress('checking')
            return { verdict: 'allow' }
          },
        }),
      ],
    })
    late?.('too late')
    expect(about(progress)).toStrictEqual([[0, 'checking', undefined]])
    expect(progress[0]?.stepId).toBeDefined()
  })

  it('is sent while the check reads the text a tool ended the turn with', async () => {
    const { progress } = await take(
      {
        declaration: SEARCH,
        run: (_args, context) => {
          context.progress('searching')
          return { content: 'found', endTurn: { text: 'two notes on tides' } }
        },
      },
      { guardrails: [guard({ checksEndTurn: true, covers: () => false })] },
    )
    expect(about(progress)).toStrictEqual([
      [0, 'searching', 'call_1'],
      [1, 'checking the ending', undefined],
    ])
  })

  it('is sent on a resumed run too, which counts from 0 again', async () => {
    const { request, sent } = await setUp({
      declaration: SEARCH,
      needsApproval: true,
      run: () => ({ content: 'found', endTurn: { text: 'two notes on tides' } }),
    })
    const withChecks: TurnRequest = {
      ...request,
      guardrails: [guard({ checksEndTurn: true, covers: () => false })],
      hooks: proposalHookRegistry([
        { id: 'load', version: '1', run: async ({ progress }) => progress('loading') },
      ]),
    }
    const paused = await runTurn(withChecks)
    expect(paused.status).toBe('suspended')
    const resumed = await resumeTurn({
      ...withChecks,
      runId: paused.runId,
      toolCallId: toolCallId('call_1'),
      decision: { approved: true },
    })
    expect(resumed.status).toBe('completed')
    expect(about(progressOf(sent))).toStrictEqual([
      [0, 'loading', undefined],
      [0, 'checking the ending', undefined],
    ])
  })
})

describe('progress from a resolver', () => {
  const PLAN: SlotDeclaration = {
    name: 'plan',
    shape: 'register',
    member: 'ref',
    resolver: 'plans',
    scope: 'conversation',
    addBy: ['system', 'model'],
    removeBy: ['system', 'model'],
    onRemoved: 'silent',
  }
  /** Written as a class, because a host may keep its own state on one. */
  class Plans implements Resolver {
    readonly id = 'plans'
    readonly version = '1'
    readonly late: ((data: JsonValue) => void)[] = []
    readonly #label = 'loading'
    async resolve(...[ref, , { progress }]: Parameters<Resolver['resolve']>) {
      this.late.push(progress)
      progress(`${this.#label} ${ref}`)
      return inlineText('swim at low tide')
    }
  }
  const setPlan = {
    op: 'state.set',
    slot: 'plan',
    member: { kind: 'ref', ref: 'week', versionId: '1' },
  } as const

  it('is sent when a hook writes the slot and when each step reads it', async () => {
    const plans = new Plans()
    const { progress } = await take(PLAIN, {
      slots: { declarations: [PLAN], resolvers: resolverRegistry([plans]) },
      hooks: proposalHookRegistry([
        {
          id: 'set-plan',
          version: '1',
          run: async (context) => {
            if (context.stepIndex > 0) return
            await context.propose({ ...setPlan, scope: 'conversation', initiator: 'system' })
          },
        },
      ]),
    })
    for (const send of plans.late) send('too late')
    expect(about(progress)).toStrictEqual([
      [0, 'loading week', undefined],
      [1, 'loading week', undefined],
      [2, 'loading week', undefined],
    ])
  })

  it('names the step and not the call when a tool’s result writes the slot', async () => {
    const { progress, events } = await take(
      { declaration: SEARCH, run: () => ({ content: 'planned', slots: [setPlan] }) },
      { slots: { declarations: [PLAN], resolvers: resolverRegistry([new Plans()]) } },
    )
    expect(about(progress)).toStrictEqual([
      [0, 'loading week', undefined],
      [1, 'loading week', undefined],
    ])
    const steps = events.filter((event) => event.type === 'step.started')
    expect(progress.map((event) => event.stepId)).toStrictEqual(steps.map((event) => event.stepId))
  })
})
