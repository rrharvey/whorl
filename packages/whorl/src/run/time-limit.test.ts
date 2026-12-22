/**
 * Time limits on a turn, a model call and a tool call.
 *
 * The limits here are a few milliseconds long, and the work they stop never
 * finishes on its own, so a test that passes shows the limit is what ended it.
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
  type RunId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import {
  toolRegistry,
  type EffectfulTool,
  type ReadOnlyTool,
  type ToolHandler,
} from '../tools/index.js'
import { tool } from '../agent/tool.js'
import { agentRunOptions, defineAgent } from '../agent/definition.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest } from './loop.js'
import { ModelStreamError, type ModelAdapter } from './model.js'
import { resolveConfig } from './policy.js'
import { readStream } from './read.js'
import { resumeTurn } from './resume-turn.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'
import { RUN_PAUSED } from './events.js'
import {
  exceededLimit,
  limitSignal,
  raceLimit,
  TimeLimitExceeded,
  workingTimeMs,
} from './time-limit.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_limits'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const NOW = 1_770_000_000_000

const jsonRenderer: Renderer = {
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

const WEATHER: ReadOnlyTool = {
  name: 'weather',
  description: 'The weather in a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  schemaVersion: '1',
  effectful: false,
}

const SEND_NOTE: EffectfulTool = {
  name: 'send_note',
  description: 'Sends a note.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: true,
}

function call(id: string, name: string): ToolCall {
  return {
    toolCallId: toolCallId(id),
    name,
    arguments: inlineText('{}', ['tool-io'], 'application/json'),
  }
}

/** A handler that never answers and ignores its signal. */
const hangs = (): Promise<never> => new Promise<never>(() => undefined)

/** A handler that answers only when its signal aborts, with an abort error. */
function waitsForAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise<never>((_, reject) => {
    signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  })
}

/** An adapter that streams one delta and then hangs until its signal aborts. */
function hangingAdapter(honorsSignal: boolean): ModelAdapter {
  return {
    providerId: 'fake',
    send(_request, options) {
      options.onDelta?.({ kind: 'output', text: 'Let me th' })
      return new Promise((_, reject) => {
        if (!honorsSignal) return
        options.signal?.addEventListener(
          'abort',
          () =>
            reject(
              new ModelStreamError(
                'cancelled',
                'aborted',
                { parts: [inlineText('Let me th', ['model-output'])], deltaCount: 1 },
                { retriable: false },
              ),
            ),
          { once: true },
        )
      })
    },
  }
}

/** An adapter that waits `ms` before each scripted answer, and stops at once when its signal aborts. */
function slowAdapter(ms: number, script: Parameters<typeof fakeModel>[0]): ModelAdapter {
  const answers = fakeModel(script)
  return {
    providerId: 'fake',
    async send(rendered, options) {
      await new Promise((resolve, reject) => {
        setTimeout(resolve, ms)
        options.signal?.addEventListener(
          'abort',
          () => reject(new ModelStreamError('cancelled', 'aborted', { parts: [], deltaCount: 0 })),
          { once: true },
        )
      })
      return answers.send(rendered, options)
    },
  }
}

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{ store: StorageDriver; conversation: ConversationWriter }> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('what is the weather?')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation }
}

function request(
  store: StorageDriver,
  conversation: ConversationWriter,
  options: {
    readonly handlers: readonly ToolHandler[]
    readonly adapter: ModelAdapter
    readonly assembly?: Partial<TurnRequest['assembly']>
    readonly signal?: AbortSignal
    readonly now?: () => number
  },
): TurnRequest {
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer: jsonRenderer,
    adapter: options.adapter,
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000, ...options.assembly },
    tools: toolRegistry(options.handlers),
    now: options.now ?? (() => NOW),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
}

async function runEvents(store: StorageDriver, runId: RunId): Promise<readonly DurableEvent[]> {
  return readStream(store, { scope: 'run', ...SCOPE, runId })
}

const ofType = (events: readonly DurableEvent[], type: string): DurableEvent[] =>
  events.filter((event) => event.type === type)

describe('a tool call limit', () => {
  it('fails a call that runs too long, and the run goes on', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, run: hangs }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { toolTimeoutMs: 10 },
      }),
    )

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')).toMatchObject([
      {
        payload: {
          name: 'weather',
          code: 'tool-timeout',
          message: 'the call to weather ran past its limit of 10 ms',
          retriable: false,
        },
      },
    ])
    const toolNode = [...conversation.tree.nodes.values()].find((node) => node.role === 'tool')
    expect(toolNode).toMatchObject({ isError: true })
  })

  it('aborts the handler signal and records the limit, not the abort error', async () => {
    const { store, conversation } = await asked()
    let aborted: unknown
    const result = await runTurn(
      request(store, conversation, {
        handlers: [
          {
            declaration: WEATHER,
            run: async (_args, context) => {
              try {
                return await waitsForAbort(context.signal)
              } finally {
                aborted = context.signal?.reason
              }
            },
          },
        ],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { toolTimeoutMs: 10 },
      }),
    )

    expect(aborted).toBeInstanceOf(TimeLimitExceeded)
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')[0]).toMatchObject({
      payload: { code: 'tool-timeout' },
    })
  })

  it("uses the tool's own timeoutMs over the agent's", async () => {
    const { store, conversation } = await asked()
    let finished = false
    const result = await runTurn(
      request(store, conversation, {
        handlers: [
          {
            declaration: WEATHER,
            timeoutMs: 1_000,
            run: async () => {
              await new Promise((resolve) => setTimeout(resolve, 30))
              finished = true
              return { content: 'sunny' }
            },
          },
        ],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { toolTimeoutMs: 5 },
      }),
    )

    expect(finished).toBe(true)
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')).toHaveLength(0)
    expect(ofType(events, 'tool.call.completed')).toHaveLength(1)
  })

  it('applies a tool timeoutMs when the agent sets no limit', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, timeoutMs: 10, run: hangs }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
      }),
    )

    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')[0]).toMatchObject({
      payload: { code: 'tool-timeout', message: 'the call to weather ran past its limit of 10 ms' },
    })
  })

  it('tells the model an effectful call may still have finished', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: SEND_NOTE, run: hangs }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'send_note')] }, {}]),
        assembly: { toolTimeoutMs: 10 },
      }),
    )

    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')[0]).toMatchObject({
      payload: {
        code: 'tool-timeout',
        message:
          'the call to send_note ran past its limit of 10 ms. It may still have finished, so check before calling it again',
      },
    })
  })

  it('times each of a batch of concurrent calls on its own', async () => {
    const { store, conversation } = await asked()
    const concurrentWeather: ReadOnlyTool = { ...WEATHER, concurrent: true }
    const result = await runTurn(
      request(store, conversation, {
        handlers: [
          {
            declaration: concurrentWeather,
            run: (args) => (args['city'] === 'Oslo' ? hangs() : { content: 'sunny' }),
          },
        ],
        adapter: fakeModel([
          {
            toolCalls: [
              {
                ...call('call_1', 'weather'),
                arguments: inlineText('{"city":"Oslo"}', ['tool-io']),
              },
              {
                ...call('call_2', 'weather'),
                arguments: inlineText('{"city":"Lima"}', ['tool-io']),
              },
            ],
          },
          {},
        ]),
        assembly: { toolTimeoutMs: 10 },
      }),
    )

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed').map((event) => event.toolCallId)).toEqual(['call_1'])
    expect(ofType(events, 'tool.call.completed').map((event) => event.toolCallId)).toEqual([
      'call_2',
    ])
  })

  it('leaves a call that finishes in time alone', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, run: () => ({ content: 'sunny' }) }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { toolTimeoutMs: 1_000 },
      }),
    )

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.completed')).toHaveLength(1)
  })

  it("keeps a host's cancel waiting for the handler, as before", async () => {
    const { store, conversation } = await asked()
    const host = new AbortController()
    let sawAbort = false
    const result = await runTurn(
      request(store, conversation, {
        handlers: [
          {
            declaration: WEATHER,
            run: async (_args, context) => {
              host.abort()
              sawAbort = context.signal?.aborted === true
              // Still answers. A host's cancel is not a time limit, so the
              // run takes this answer.
              return { content: 'sunny' }
            },
          },
        ],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { toolTimeoutMs: 1_000 },
        signal: host.signal,
      }),
    )

    expect(sawAbort).toBe(true)
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.completed')).toHaveLength(1)
  })
})

describe('a model call limit', () => {
  it('fails the run with model-call-timeout and keeps the partial text', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [],
        adapter: hangingAdapter(true),
        assembly: { modelCallTimeoutMs: 10 },
      }),
    )

    expect(result).toMatchObject({
      status: 'failed',
      code: 'model-call-timeout',
      message: 'the model request ran past its limit of 10 ms',
    })
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'model.response.failed')[0]).toMatchObject({
      payload: { code: 'model-call-timeout', retriable: false, deltaCount: 1 },
    })
    expect(ofType(events, 'run.failed')[0]).toMatchObject({
      payload: { code: 'model-call-timeout', retriable: false },
    })
    const assistant = [...conversation.tree.nodes.values()].find(
      (node) => node.role === 'assistant',
    )
    expect(assistant).toBeDefined()
  })

  it('stops waiting for an adapter that ignores its signal', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [],
        adapter: hangingAdapter(false),
        assembly: { modelCallTimeoutMs: 10 },
      }),
    )

    expect(result).toMatchObject({ status: 'failed', code: 'model-call-timeout' })
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'model.response.failed')[0]).toMatchObject({
      payload: { code: 'model-call-timeout', deltaCount: 0 },
    })
  })

  it("leaves a host's cancel reported as the adapter reports it", async () => {
    const { store, conversation } = await asked()
    const host = new AbortController()
    const adapter = hangingAdapter(true)
    const pending = runTurn(
      request(store, conversation, {
        handlers: [],
        adapter,
        assembly: { modelCallTimeoutMs: 60_000 },
        signal: host.signal,
      }),
    )
    setTimeout(() => host.abort(), 10)

    expect(await pending).toMatchObject({ status: 'failed', code: 'cancelled' })
  })

  it('times each request on its own', async () => {
    const { store, conversation } = await asked()
    // Each request takes 15 ms, under a 25 ms limit, and two of them together
    // take longer than the limit.
    const adapter = slowAdapter(15, [{ toolCalls: [call('call_1', 'weather')] }, {}])
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, run: () => ({ content: 'sunny' }) }],
        adapter,
        assembly: { modelCallTimeoutMs: 25 },
      }),
    )

    expect(result.status).toBe('completed')
  })
})

describe('a turn limit', () => {
  it('fails the run with turn-timeout when a tool holds it too long', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, run: hangs }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { turnTimeoutMs: 20 },
      }),
    )

    expect(result).toMatchObject({
      status: 'failed',
      code: 'turn-timeout',
      message: 'the turn ran past its limit of 20 ms of working time',
    })
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'tool.call.failed')[0]).toMatchObject({
      payload: { code: 'turn-timeout' },
    })
    // The run stops before another step, so no second model request goes out.
    expect(ofType(events, 'step.started')).toHaveLength(1)
    expect(ofType(events, 'model.request.started')).toHaveLength(1)
    expect(ofType(events, 'run.failed')[0]).toMatchObject({
      payload: { code: 'turn-timeout', retriable: false },
    })
  })

  it('fails the run with turn-timeout when the model holds it too long', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [],
        adapter: hangingAdapter(true),
        assembly: { turnTimeoutMs: 10 },
      }),
    )

    expect(result).toMatchObject({ status: 'failed', code: 'turn-timeout' })
    const events = await runEvents(store, result.runId)
    expect(ofType(events, 'model.response.failed')[0]).toMatchObject({
      payload: { code: 'turn-timeout' },
    })
  })

  it('takes the shorter of the turn and the call limit', async () => {
    const { store, conversation } = await asked()
    const result = await runTurn(
      request(store, conversation, {
        handlers: [{ declaration: WEATHER, run: hangs }],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }, {}]),
        assembly: { turnTimeoutMs: 10, toolTimeoutMs: 60_000 },
      }),
    )

    expect(result).toMatchObject({ status: 'failed', code: 'turn-timeout' })
  })

  it('does not count the time a run spends paused for approval', async () => {
    const { store, conversation } = await asked()
    let clock = NOW
    const now = (): number => clock
    const approved: ToolHandler = {
      declaration: WEATHER,
      needsApproval: true,
      run: () => ({ content: 'sunny' }),
    }
    const paused = await runTurn(
      request(store, conversation, {
        handlers: [approved],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }]),
        assembly: { turnTimeoutMs: 1_000 },
        now,
      }),
    )
    expect(paused.status).toBe('suspended')

    // A person answers an hour later. The answer after it takes 30 ms, so a
    // turn that counted the hour would run out while it waits.
    clock += 60 * 60 * 1_000
    const result = await resumeTurn({
      ...request(store, conversation, {
        handlers: [approved],
        adapter: slowAdapter(30, {}),
        assembly: { turnTimeoutMs: 1_000 },
        now,
      }),
      context: USER,
      runId: paused.runId,
      toolCallId: toolCallId('call_1'),
      decision: { approved: true },
    })

    expect(result.status).toBe('completed')
  })

  it('leaves out the time between a crash and the recovery that took the run over', () => {
    expect(
      workingTimeMs([
        { type: 'run.started', ts: 1_000 },
        { type: 'step.started', ts: 1_500 },
        // The process died here, and a restart recovered the run an hour later.
        { type: 'run.recovered', ts: 3_601_500 },
        { type: 'step.started', ts: 3_602_000 },
      ]),
    ).toBe(1_000)
  })

  it('counts the working time a run spent before it paused', async () => {
    const { store, conversation } = await asked()
    // Each read of the clock moves it a second on, so the first part of the
    // run spends several seconds of working time by its own events.
    let clock = NOW
    const now = (): number => (clock += 1_000)
    const approved: ToolHandler = {
      declaration: WEATHER,
      needsApproval: true,
      run: () => ({ content: 'sunny' }),
    }
    const paused = await runTurn(
      request(store, conversation, {
        handlers: [approved],
        adapter: fakeModel([{ toolCalls: [call('call_1', 'weather')] }]),
        now,
      }),
    )
    const used = workingTimeMs(await runEvents(store, paused.runId))
    expect(used).toBeGreaterThan(1_000)

    const result = await resumeTurn({
      ...request(store, conversation, {
        handlers: [approved],
        adapter: hangingAdapter(true),
        assembly: { turnTimeoutMs: used },
        now,
      }),
      context: USER,
      runId: paused.runId,
      toolCallId: toolCallId('call_1'),
      decision: { approved: true },
    })

    expect(result).toMatchObject({ status: 'failed', code: 'turn-timeout' })
  })
})

const at = (type: string, ts: number): Pick<DurableEvent, 'type' | 'ts'> => ({ type, ts })

describe('working time', () => {
  it('is zero for a run with no events', () => {
    expect(workingTimeMs([])).toBe(0)
  })

  it('runs from the first event to the last', () => {
    expect(workingTimeMs([at('run.started', 100), at('step.started', 150), at('x', 400)])).toBe(300)
  })

  it('leaves out the time between a pause and the next event', () => {
    expect(
      workingTimeMs([
        at('run.started', 0),
        at('step.started', 50),
        at(RUN_PAUSED, 100),
        at('tool.call.authorized', 10_000),
        at('step.completed', 10_030),
        at(RUN_PAUSED, 10_040),
        at('tool.call.completed', 50_000),
        at('run.completed', 50_005),
      ]),
    ).toBe(100 + 40 + 5)
  })
})

describe('the limit helpers', () => {
  it('hand the parent signal back when no limit is set', () => {
    const parent = new AbortController().signal
    expect(limitSignal(parent, undefined, () => new TimeLimitExceeded('x', 'x')).signal).toBe(
      parent,
    )
  })

  it("tell a limit from a host's abort", () => {
    const host = new AbortController()
    host.abort(new Error('stop'))
    expect(exceededLimit(host.signal)).toBeUndefined()
    expect(exceededLimit(undefined)).toBeUndefined()
    const limit = new AbortController()
    const reason = new TimeLimitExceeded('tool-timeout', 'too long')
    limit.abort(reason)
    expect(exceededLimit(limit.signal)).toBe(reason)
  })

  it('race work against a signal that already ran out', async () => {
    const limit = new AbortController()
    limit.abort(new TimeLimitExceeded('tool-timeout', 'too long'))
    const raced = await raceLimit(hangs(), limit.signal)
    expect(raced).toMatchObject({ exceeded: { code: 'tool-timeout' } })
  })

  it('pass a rejection from the work through', async () => {
    const limit = new AbortController()
    await expect(raceLimit(Promise.reject(new Error('boom')), limit.signal)).rejects.toThrow('boom')
  })
})

describe('checking the limits', () => {
  it.each(['turnTimeoutMs', 'modelCallTimeoutMs', 'toolTimeoutMs'] as const)(
    'refuses a %s that is not a positive number',
    (field) => {
      for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => resolveConfig({ budgetLimit: 1_000, [field]: bad })).toThrow(TypeError)
        expect(() => defineAgent({ model: 'm', systemPrompt: 's', [field]: bad })).toThrow(
          `${field} must be a positive number of milliseconds`,
        )
      }
    },
  )

  it("refuses a tool's timeoutMs that is not a positive number", () => {
    expect(() =>
      tool({
        name: 'weather',
        description: 'The weather.',
        inputSchema: { type: 'object' },
        timeoutMs: 0,
        run: () => 'sunny',
      }),
    ).toThrow('weather: timeoutMs must be a positive number of milliseconds, got 0')
  })

  it("carries a tool's timeoutMs onto its handler", () => {
    const handler = tool({
      name: 'weather',
      description: 'The weather.',
      inputSchema: { type: 'object' },
      timeoutMs: 2_500,
      run: () => 'sunny',
    })
    expect(handler.timeoutMs).toBe(2_500)
  })

  it('passes the limits from a definition to the run', () => {
    const agent = defineAgent({
      model: 'm',
      systemPrompt: 's',
      turnTimeoutMs: 60_000,
      modelCallTimeoutMs: 30_000,
      toolTimeoutMs: 5_000,
    })
    const options = agentRunOptions(agent, { renderer: jsonRenderer, adapter: fakeModel() })
    expect(options.assembly).toMatchObject({
      turnTimeoutMs: 60_000,
      modelCallTimeoutMs: 30_000,
      toolTimeoutMs: 5_000,
    })
    expect(resolveConfig(options.assembly)).toMatchObject({
      turnTimeoutMs: 60_000,
      modelCallTimeoutMs: 30_000,
      toolTimeoutMs: 5_000,
    })
  })
})
