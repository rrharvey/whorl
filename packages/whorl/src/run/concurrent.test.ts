/**
 * Calls whose tools set `concurrent` run at the same time.
 *
 * The handlers here wait on each other, so a test that expects overlap only
 * finishes when the loop really started the calls together. Every result still
 * reaches the conversation in the order the model asked for it.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
  type ToolCall,
} from '../conversation/index.js'
import { foldStream } from '../conversation/fold.js'
import {
  conversationId,
  principalId,
  tenantId,
  toolCallId,
  traceId,
  type DurableEvent,
  type EventId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import {
  toolRegistry,
  type ToolContext,
  type ReadOnlyTool,
  type ToolHandler,
  type ToolResult,
} from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import type { ToolCallStartedPayload } from './events.js'
import { fakeModel } from './fake-model.js'
import type { ToolFulfiller } from './fulfil.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { resolveConfig } from './policy.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify(
        input.blocks.map((block) => ({ role: block.role, parts: block.parts.length })),
      ),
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

const opened: StorageDriver[] = []

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function asked(): Promise<{
  store: StorageDriver
  conversation: ConversationWriter
  causedBy: EventId
}> {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    now: () => 1_770_000_000_000,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('what is the weather in three cities?')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { store, conversation, causedBy: sent.eventId }
}

interface Turn {
  readonly calls: readonly ToolCall[]
  readonly tools: readonly ToolHandler[]
  readonly toolConcurrency?: number
  readonly fulfiller?: ToolFulfiller
  readonly now?: () => number
}

async function take(turn: Turn): Promise<{
  result: TurnResult
  events: readonly DurableEvent[]
  conversation: ConversationWriter
  store: StorageDriver
}> {
  const { store, conversation, causedBy } = await asked()
  const request: TurnRequest = {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system', causedBy },
    renderer: jsonRenderer,
    adapter: fakeModel([{ toolCalls: turn.calls }, {}]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: {
      budgetLimit: 100_000,
      ...(turn.toolConcurrency === undefined ? {} : { toolConcurrency: turn.toolConcurrency }),
    },
    tools: toolRegistry(turn.tools),
    ...(turn.fulfiller === undefined ? {} : { fulfiller: turn.fulfiller }),
    now: turn.now ?? (() => 1_770_000_000_000),
  }
  const result = await runTurn(request)
  const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
  return { result, events, conversation, store }
}

function call(id: string, tool: string, city: string): ToolCall {
  return {
    toolCallId: toolCallId(id),
    name: tool,
    arguments: inlineText(JSON.stringify({ city }), ['tool-io'], 'application/json'),
  }
}

function declaration(name: string, concurrent: boolean): ReadOnlyTool {
  return {
    name,
    description: 'Looks up the forecast for a city',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: false,
    ...(concurrent ? { concurrent: true } : {}),
  }
}

/**
 * Resolves once `size` callers have arrived. A caller that waits longer than
 * a second gets `false`, so a test of overlap fails instead of hanging when the
 * calls run one at a time.
 */
function barrier(size: number): () => Promise<boolean> {
  let arrived = 0
  let open: (() => void) | undefined
  const all = new Promise<void>((resolve) => {
    open = resolve
  })
  return async () => {
    arrived += 1
    if (arrived === size) open?.()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), 1000)
    })
    const met = await Promise.race([all.then(() => true), late])
    clearTimeout(timer)
    return met
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function ofType(events: readonly DurableEvent[], type: string): readonly DurableEvent[] {
  return events.filter((event) => event.type === type)
}

function started(events: readonly DurableEvent[]): ToolCallStartedPayload[] {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return ofType(events, 'tool.call.started').map((event) => event.payload as ToolCallStartedPayload)
}

async function toolNodes(store: StorageDriver, conversation: ConversationWriter) {
  const tree = await foldStream(store, conversation.stream)
  return [...tree.nodes.values()].filter((node) => node.role === 'tool')
}

describe('calls whose tools set concurrent', () => {
  it('run at the same time, and their results land in the order the model asked', async () => {
    const meet = barrier(3)
    const overlapped: boolean[] = []
    const finished: string[] = []
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: async (args, context): Promise<ToolResult> => {
        overlapped.push(await meet())
        // The first call finishes last.
        if (context.toolCallId === 'call_1') await pause(10)
        finished.push(context.toolCallId)
        return { content: `sun in ${String(args['city'])}` }
      },
    }

    const { result, events, store, conversation } = await take({
      calls: [
        call('call_1', 'forecast', 'Oslo'),
        call('call_2', 'forecast', 'Lima'),
        call('call_3', 'forecast', 'Pune'),
      ],
      tools: [forecast],
    })

    expect(result.status).toBe('completed')
    expect(overlapped).toStrictEqual([true, true, true])
    expect(finished.at(-1)).toBe('call_1')
    expect(ofType(events, 'tool.call.completed').map((event) => event.toolCallId)).toStrictEqual([
      'call_1',
      'call_2',
      'call_3',
    ])
    const nodes = await toolNodes(store, conversation)
    expect(nodes.map((node) => node.toolCallId)).toStrictEqual(['call_1', 'call_2', 'call_3'])
    expect(nodes.map((node) => node.parts[0])).toMatchObject([
      { data: 'sun in Oslo' },
      { data: 'sun in Lima' },
      { data: 'sun in Pune' },
    ])
  })

  it('records the batch on each started event, after every requested event', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (): ToolResult => ({ content: 'sun' }),
    }

    const { events } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
    })

    const toolEvents = events
      .filter((event) => event.type.startsWith('tool.call.'))
      .map((event) => `${event.type} ${String(event.toolCallId)}`)
    expect(toolEvents).toStrictEqual([
      'tool.call.requested call_1',
      'tool.call.requested call_2',
      'tool.call.started call_1',
      'tool.call.started call_2',
      'tool.call.completed call_1',
      'tool.call.completed call_2',
    ])
    const batch = { toolCallIds: ['call_1', 'call_2'], concurrency: 4 }
    expect(started(events).map((payload) => payload.batch)).toStrictEqual([batch, batch])
  })

  it('run no more at once than toolConcurrency, and a waiting call starts when it gets a place', async () => {
    let clock = 1_000
    let running = 0
    let most = 0
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: async (_args, context): Promise<ToolResult> => {
        running += 1
        most = Math.max(most, running)
        await pause(1)
        if (context.toolCallId === 'call_1') clock = 2_000
        running -= 1
        return { content: 'sun' }
      },
    }

    const { events } = await take({
      calls: [
        call('call_1', 'forecast', 'Oslo'),
        call('call_2', 'forecast', 'Lima'),
        call('call_3', 'forecast', 'Pune'),
      ],
      tools: [forecast],
      toolConcurrency: 2,
      now: () => clock,
    })

    expect(most).toBe(2)
    const starts = ofType(events, 'tool.call.started')
    expect(starts.map((event) => event.toolCallId)).toStrictEqual(['call_1', 'call_2', 'call_3'])
    expect(starts.map((event) => event.ts)).toStrictEqual([1_000, 1_000, 2_000])
    expect(started(events)[2]?.batch?.concurrency).toBe(2)
  })

  it('hands every call in the batch the path from before it', async () => {
    const lastRoles: string[] = []
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (_args, context: ToolContext): ToolResult => {
        lastRoles.push(context.path.at(-1)?.role ?? 'none')
        return { content: 'sun' }
      },
    }

    await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
    })

    expect(lastRoles).toStrictEqual(['assistant', 'assistant'])
  })

  it('ends the turn with the first ending in the model’s order, even when it settles last', async () => {
    const ending: ToolHandler = {
      declaration: declaration('forecast', true),
      run: async (_args, context): Promise<ToolResult> => {
        if (context.toolCallId === 'call_1') await pause(10)
        return { content: 'sun', endTurn: { text: `answer from ${context.toolCallId}` } }
      },
    }

    const { result } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [ending],
    })

    if (result.status !== 'completed') throw new Error('the run should have completed')
    expect(result.endedBy).toBe('call_1')
  })

  it('gives a handler that throws its own failure, and the others their results', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (args): ToolResult => {
        if (args['city'] === 'Lima') throw new Error('the forecast service is down')
        return { content: 'sun' }
      },
    }

    const { result, events } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
    })

    expect(result.status).toBe('completed')
    expect(ofType(events, 'tool.call.completed').map((event) => event.toolCallId)).toStrictEqual([
      'call_1',
    ])
    expect(ofType(events, 'tool.call.failed').map((event) => event.toolCallId)).toStrictEqual([
      'call_2',
    ])
  })

  it('writes every outcome before a commit fails, so no call is left open', async () => {
    let moved = false
    let writer: ConversationWriter | undefined
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: async (_args, context): Promise<ToolResult> => {
        // A user message lands while the calls run, so the first commit finds
        // the head moved.
        if (context.toolCallId === 'call_2' && writer !== undefined && !moved) {
          moved = true
          await writer.appendMessage({
            ...USER,
            expectedHeadNodeId: writer.tree.head,
            role: 'user',
            parts: [inlineText('never mind')],
          })
        }
        return { content: 'sun' }
      },
    }
    const { store, conversation, causedBy } = await asked()
    writer = conversation
    const result = await runTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system', causedBy },
      renderer: jsonRenderer,
      adapter: fakeModel([
        { toolCalls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')] },
      ]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      tools: toolRegistry([forecast]),
      now: () => 1_770_000_000_000,
    })
    const events = await readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })

    expect(result.status).toBe('failed')
    expect(ofType(events, 'tool.call.completed')).toHaveLength(2)
    expect(events.at(-1)?.type).toBe('run.failed')
    expect(reconcile(result.runId, events).dangling).toStrictEqual([])
  })
})

describe('calls that run alone', () => {
  it('a tool without concurrent runs each call after the one before it', async () => {
    const pathLengths: number[] = []
    const forecast: ToolHandler = {
      declaration: declaration('forecast', false),
      run: (_args, context): ToolResult => {
        pathLengths.push(context.path.length)
        return { content: 'sun' }
      },
    }

    const { events } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
    })

    expect(pathLengths).toStrictEqual([2, 3])
    expect(started(events).every((payload) => payload.batch === undefined)).toBe(true)
  })

  it('an effectful call between two concurrent ones splits them into calls that run alone', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (): ToolResult => ({ content: 'sun' }),
    }
    const save: ToolHandler = {
      declaration: {
        name: 'save_note',
        description: 'Saves a note',
        inputSchema: { type: 'object' },
        schemaVersion: '1',
        effectful: true,
        honorsIdempotencyKey: true,
      },
      run: (): ToolResult => ({ content: 'saved' }),
    }

    const { events } = await take({
      calls: [
        call('call_1', 'forecast', 'Oslo'),
        call('call_2', 'save_note', 'Oslo'),
        call('call_3', 'forecast', 'Lima'),
      ],
      tools: [forecast, save],
    })

    expect(started(events).every((payload) => payload.batch === undefined)).toBe(true)
    const order = events
      .filter(
        (event) => event.type === 'tool.call.requested' || event.type === 'tool.call.completed',
      )
      .map((event) => `${event.type.slice(10)} ${String(event.toolCallId)}`)
    expect(order).toStrictEqual([
      'requested call_1',
      'completed call_1',
      'requested call_2',
      'completed call_2',
      'requested call_3',
      'completed call_3',
    ])
  })

  it('a denied call ends the batch before it, and the calls after it form their own', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (): ToolResult => ({ content: 'sun' }),
    }

    const { events } = await take({
      calls: [
        call('call_1', 'forecast', 'Oslo'),
        call('call_2', 'no_such_tool', 'Oslo'),
        call('call_3', 'forecast', 'Lima'),
        call('call_4', 'forecast', 'Pune'),
      ],
      tools: [forecast],
    })

    expect(ofType(events, 'tool.call.denied').map((event) => event.toolCallId)).toStrictEqual([
      'call_2',
    ])
    expect(started(events).map((payload) => payload.batch?.toolCallIds)).toStrictEqual([
      undefined,
      ['call_3', 'call_4'],
      ['call_3', 'call_4'],
    ])
  })

  it('a toolConcurrency of 1 batches nothing', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (): ToolResult => ({ content: 'sun' }),
    }

    const { events } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
      toolConcurrency: 1,
    })

    expect(started(events).every((payload) => payload.batch === undefined)).toBe(true)
  })

  it('a replay batches nothing, because the fulfiller answers every call', async () => {
    const forecast: ToolHandler = {
      declaration: declaration('forecast', true),
      run: (): ToolResult => {
        throw new Error('a replay never reaches the handler')
      },
    }
    const fulfiller: ToolFulfiller = {
      fulfil: () => ({ kind: 'result', result: { content: 'recorded sun' } }),
    }

    const { result, events } = await take({
      calls: [call('call_1', 'forecast', 'Oslo'), call('call_2', 'forecast', 'Lima')],
      tools: [forecast],
      fulfiller,
    })

    expect(result.status).toBe('completed')
    expect(started(events).every((payload) => payload.batch === undefined)).toBe(true)
  })
})

describe('toolConcurrency', () => {
  it('defaults to 4 and refuses anything but a whole number of at least 1', () => {
    expect(resolveConfig({ budgetLimit: 1 }).toolConcurrency).toBe(4)
    expect(() => resolveConfig({ budgetLimit: 1, toolConcurrency: 0 })).toThrow(/toolConcurrency/)
    expect(() => resolveConfig({ budgetLimit: 1, toolConcurrency: 1.5 })).toThrow(/toolConcurrency/)
  })
})
