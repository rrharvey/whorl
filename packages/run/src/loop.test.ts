import {
  foldStream,
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type DurableEvent,
  type EventId,
} from '@rharvey/whorl-events'
import type { ToolCall } from '@rharvey/whorl-conversation'
import { toolCallId } from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { emptySlotState, type SlotDeclaration, type SlotOperation } from '@rharvey/whorl-slots'
import {
  idempotencyKey,
  ToolError,
  toolRegistry,
  type ToolArguments,
  type ToolContext,
  type ToolDeclaration,
  type ToolHandler,
  type ToolResult,
} from '@rharvey/whorl-tools'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText, renderedHash } from './content.js'
import { systemPromptHash } from './default.js'
import {
  isStated,
  type ContextAssembledPayload,
  type ModelResponseFailedPayload,
  type ToolCallStartedPayload,
  type TransientRunEvent,
} from './events.js'
import { fakeModel, type FakeModel } from './fake-model.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import type { ProviderRequest, RenderInput, Renderer, SamplingParams } from './render.js'
import { resolverRegistry } from './resolver.js'
import { appendSlotOperation } from './state-writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

/** Any 32 bytes will do here; nothing in these tests reads the hash back. */
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const SAMPLING: SamplingParams = { maxOutputTokens: 64 }

/**
 * A renderer with nothing in it but JSON. The loop only cares that bytes come
 * out and that the same blocks give the same bytes.
 */
const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({
        model: input.model,
        blocks: input.blocks.map((block) => ({
          role: block.role,
          text: block.parts
            .map((part) => (part.kind === 'text' || part.kind === 'data' ? part.text : part.kind))
            .join(''),
        })),
        sampling: input.sampling,
        tools: input.tools.map((tool) => tool.name),
      }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      sampling: input.sampling,
    }
  },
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

/** A conversation with one user message in it, and the id of that message. */
async function asked(
  store: StorageDriver,
  text = 'hello',
): Promise<{ conversation: ConversationWriter; causedBy: EventId }> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => 1_770_000_000_000,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText(text)],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { conversation, causedBy: sent.eventId }
}

interface TurnOverrides {
  readonly adapter?: FakeModel
  readonly assembly?: TurnRequest['assembly']
  readonly sink?: TurnRequest['sink']
  readonly renderer?: Renderer
  readonly tools?: TurnRequest['tools']
  readonly slots?: TurnRequest['slots']
}

async function take(
  store: StorageDriver,
  conversation: ConversationWriter,
  causedBy: EventId,
  over: TurnOverrides = {},
): Promise<TurnResult> {
  return runTurn({
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system', causedBy },
    renderer: over.renderer ?? jsonRenderer,
    adapter: over.adapter ?? fakeModel(),
    model: 'fake-1',
    sampling: SAMPLING,
    assembly: over.assembly ?? { budgetLimit: 100_000 },
    ...(over.tools === undefined ? {} : { tools: over.tools }),
    ...(over.slots === undefined ? {} : { slots: over.slots }),
    now: () => 1_770_000_000_000,
    ...(over.sink === undefined ? {} : { sink: over.sink }),
  })
}

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

async function runEvents(
  store: StorageDriver,
  result: TurnResult,
): Promise<readonly DurableEvent[]> {
  return readStream(store, {
    scope: 'run',
    ...SCOPE,
    runId: result.runId,
  })
}

describe('a turn that works', () => {
  it('writes the eight events of a turn, in order, across two streams', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)

    expect(result.ok).toBe(true)
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    // The eighth is the assistant message, on the conversation stream.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual([
      'message.appended',
      'message.appended',
    ])
  })

  it('appends the model’s answer, and the tree holds it after a reopen', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel({
      deltas: [
        { kind: 'output', text: 'the answer ' },
        { kind: 'output', text: 'is 42' },
      ],
    })
    const result = await take(store, conversation, causedBy, { adapter })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    // Folded cold, from the log, by the same code a fresh process would run.
    const tree = await foldStream(store, conversation.stream)
    expect(tree.head).toBe(result.head)
    const answer = tree.nodes.get(result.head)
    expect(answer?.role).toBe('assistant')
    expect(answer?.parts.map((part) => (part.kind === 'inline' ? part.data : ''))).toStrictEqual([
      'the answer is 42',
    ])
  })

  it('records a recipe whose `renderedHash` covers the bytes that went out', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel()
    const result = await take(store, conversation, causedBy, { adapter })

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    const sent = adapter.sent[0]

    expect(sent).toBeDefined()
    expect(recipe.renderedHash).toBe(renderedHash(sent?.body ?? new Uint8Array()))
    expect(recipe.rendererVersion).toBe('fake/json@1')
    expect(recipe.model).toBe('fake-1')
    expect(recipe.providerId).toBe('fake')
    expect(recipe.assemblyPolicyId).toBe('whorl/default')
    expect(recipe.budgetEstimatorVersion).toBe('whorl/chars-4@1')
    expect(recipe.contextIntegrity).toBe('reconstructible')
    expect(recipe.assembledAt).toBe(1_770_000_000_000)
  })

  it('records the system prompt text, not just its version', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      assembly: {
        budgetLimit: 100_000,
        systemPrompt: { text: 'be brief', version: 'sp@7' },
        includeDate: true,
      },
    })

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload

    // A one-step run always states it in full.
    expect(assembled?.v).toBe(3)
    expect(recipe.systemPrompt).toStrictEqual({
      value: 'be brief',
      hash: systemPromptHash('be brief'),
    })
    expect(recipe.systemPromptVersion).toBe('sp@7')
    // The flags that decide what renders, so a rebuild is not handed them out
    // of band.
    expect(recipe.includeDate).toBe(true)
    expect(recipe.includeInterrupted).toBe(false)
    expect(recipe.restatementSteps).toStrictEqual({ systemPrompt: 20, tools: 20, slots: 20 })
  })

  it('says how big the request was, on the event that sent it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel()
    const result = await take(store, conversation, causedBy, { adapter })

    const events = await runEvents(store, result)
    const started = events.find((event) => event.type === 'model.request.started')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = started?.payload as { renderedBytes: number }
    expect(payload.renderedBytes).toBe(adapter.sent[0]?.body.byteLength)
  })

  it('gives the conversation seq back, which is all read-your-writes needs', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)
    expect(result.ok === true && result.seq).toBe(2)
  })
})

describe('deltas', () => {
  it('reach the sink anchored on the request, gap-free, with no seq', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const seen: TransientRunEvent[] = []
    const adapter = fakeModel({
      deltas: [
        { kind: 'output', text: 'a' },
        { kind: 'reasoning', text: 'b' },
        { kind: 'output', text: 'c' },
      ],
    })
    const result = await take(store, conversation, causedBy, {
      adapter,
      sink: (event) => seen.push(event),
    })

    const events = await runEvents(store, result)
    const request = events.find((event) => event.type === 'model.request.started')

    expect(seen.map((event) => event.payload.deltaIndex)).toStrictEqual([0, 1, 2])
    expect(seen.every((event) => event.payload.anchorId === request?.id)).toBe(true)
    expect(seen.every((event) => event.seq === undefined)).toBe(true)
    expect(seen.map((event) => event.type)).toStrictEqual([
      'model.output.delta',
      'model.reasoning.delta',
      'model.output.delta',
    ])
  })

  it('are counted on the durable record, because the channel may drop them all', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel({
      deltas: [
        { kind: 'output', text: 'a' },
        { kind: 'output', text: 'b' },
      ],
    })
    // No sink at all: every delta is dropped on the floor.
    const result = await take(store, conversation, causedBy, { adapter })
    const events = await runEvents(store, result)
    const completed = events.find((event) => event.type === 'model.response.completed')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as { deltaCount: number } | undefined
    expect(payload?.deltaCount).toBe(2)
  })
})

/** Two deltas scripted, one delivered, then the provider hangs up. */
const broken = (): FakeModel =>
  fakeModel({
    deltas: [
      { kind: 'output', text: 'half an ' },
      { kind: 'output', text: 'answer' },
    ],
    failAfter: 1,
    failure: { code: 'overloaded', message: 'the provider hung up', retriable: true },
  })

describe('a stream that breaks', () => {
  it('records the partial output, marks the node interrupted, and fails both entities', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, { adapter: broken() })

    expect(result.ok).toBe(false)
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.failed',
      'step.failed',
      'run.failed',
    ])

    if (result.ok) throw new Error('the stream should have broken')
    const head = result.head
    expect(head).toBeDefined()
    if (head === undefined) return

    // Partial output the user already read is a fact, so it is a node — marked,
    // not hidden.
    const tree = await foldStream(store, conversation.stream)
    const node = tree.nodes.get(head)
    expect(node?.interrupted).toBe(true)
    expect(node?.parts.map((part) => (part.kind === 'inline' ? part.data : ''))).toStrictEqual([
      'half an ',
    ])
  })

  it('carries the partial parts and the delta count on the failed record', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, { adapter: broken() })

    const events = await runEvents(store, result)
    const failed = events.find((event) => event.type === 'model.response.failed')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = failed?.payload as ModelResponseFailedPayload
    expect(payload.code).toBe('overloaded')
    expect(payload.retriable).toBe(true)
    expect(payload.deltaCount).toBe(1)
    expect(payload.parts).toHaveLength(1)
  })

  it('appends nothing when nothing arrived', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel({
      deltas: [{ kind: 'output', text: 'a' }],
      failAfter: 0,
      failure: { code: 'refused', message: 'nothing came back' },
    })
    const result = await take(store, conversation, causedBy, { adapter })

    expect(result.ok).toBe(false)
    // An empty assistant turn would be a message that never happened.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual(['message.appended'])
  })
})

describe('the hard limit', () => {
  it('fails the step, and writes `context.assembled` anyway', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store, 'x'.repeat(400))
    const result = await take(store, conversation, causedBy, { assembly: { budgetLimit: 4 } })

    if (result.ok) throw new Error('the limit should have stopped it')
    expect(result.code).toBe('over-hard-limit')
    // The record of what we tried to send is worth more than the tidiness of
    // not writing one for a failed step.
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'step.failed',
      'run.failed',
    ])
  })

  it('never sends the request', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store, 'x'.repeat(400))
    const adapter = fakeModel()
    await take(store, conversation, causedBy, { adapter, assembly: { budgetLimit: 4 } })
    expect(adapter.sent).toHaveLength(0)
  })
})

describe('a head that moved', () => {
  it('fails the step rather than inventing regeneration', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)

    // The user forks the moment the request goes out.
    const adapter = fakeModel()
    const forking: Renderer = {
      ...jsonRenderer,
      render(input: RenderInput): ProviderRequest {
        void conversation.appendMessage({
          ...USER,
          expectedHeadNodeId: conversation.head,
          role: 'user',
          parts: [inlineText('actually, never mind')],
        })
        return jsonRenderer.render(input)
      },
    }
    const result = await take(store, conversation, causedBy, { adapter, renderer: forking })

    if (result.ok) throw new Error('the fork should have won')
    expect(result.code).toBe('stale-head')
    const events = types(await runEvents(store, result))
    expect(events).toContain('model.response.completed')
    expect(events.at(-1)).toBe('run.failed')
    // The answer had nowhere to go, so no assistant node exists.
    const tree = await foldStream(store, conversation.stream)
    expect([...tree.nodes.values()].every((node) => node.role === 'user')).toBe(true)
  })
})

describe('assembly that cannot run', () => {
  it('turns an `AssemblyError` into a step failure carrying its code', async () => {
    const store = driver()
    const conversation = await openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    // No messages at all, so there is nothing to assemble.
    const result = await runTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system' },
      renderer: jsonRenderer,
      adapter: fakeModel(),
      model: 'fake-1',
      sampling: SAMPLING,
      assembly: { budgetLimit: 1000 },
    })

    if (result.ok) throw new Error('there was nothing to assemble')
    expect(result.code).toBe('empty-path')
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'step.failed',
      'run.failed',
    ])
  })
})

const ECHO_SHAPE = {
  name: 'echo',
  description: 'Says back what it was given',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
} as const

const ECHO: ToolDeclaration = {
  ...ECHO_SHAPE,
  effectful: false,
}

/** The same tool, declared as one that changes the world and cannot be retried. */
const RISKY_ECHO: ToolDeclaration = {
  ...ECHO_SHAPE,
  effectful: true,
  honorsIdempotencyKey: false,
}

/** A tool that answers, and records what it was asked. */
function echoTool(declaration: ToolDeclaration = ECHO): {
  readonly handler: ToolHandler
  readonly calls: { args: ToolArguments; key: string }[]
} {
  const calls: { args: ToolArguments; key: string }[] = []
  const run = (args: ToolArguments, context: ToolContext): ToolResult => {
    calls.push({ args, key: context.idempotencyKey })
    return { content: `echo: ${String(args['say'])}` }
  }
  // The branch is the union doing its job: a handler is paired with its
  // declaration shape, so one object literal cannot stand in for both.
  const handler: ToolHandler = declaration.effectful ? { declaration, run } : { declaration, run }
  return { handler, calls }
}

const CALL_ONE: ToolCall = {
  toolCallId: toolCallId('call_1'),
  name: 'echo',
  arguments: inlineText('{"say":"hi"}', ['tool-io'], 'application/json'),
}

describe('a turn with tools', () => {
  it('runs the whole lifecycle and takes a second step', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler, calls } = echoTool()
    const adapter = fakeModel([
      { deltas: [{ kind: 'output', text: 'let me check' }], toolCalls: [CALL_ONE] },
      { deltas: [{ kind: 'output', text: 'it said hi' }] },
    ])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    expect(result.stepCount).toBe(2)
    expect(types(await runEvents(store, result))).toStrictEqual([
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

    // The tool saw parsed arguments and a key, and the tree grew four nodes:
    // the question, the assistant turn that asked, the result, and the answer.
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args).toStrictEqual({ say: 'hi' })
    expect(calls[0]?.key).toMatch(/^whorl_[0-9a-f]{32}$/)
    const tree = await foldStream(store, conversation.stream)
    expect([...tree.nodes.values()].map((node) => node.role)).toStrictEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ])
  })

  it('points the second step back at the first, for the prompt and the tools', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])
    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([echoTool().handler]),
      assembly: {
        budgetLimit: 100_000,
        systemPrompt: { text: 'be brief', version: 'sp@7' },
      },
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    const assembled = (await runEvents(store, result)).filter(
      (event) => event.type === 'context.assembled',
    )
    expect(assembled).toHaveLength(2)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const first = assembled[0]?.payload as ContextAssembledPayload
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const second = assembled[1]?.payload as ContextAssembledPayload

    // Step 0 states both in full. Step 1 points both back at step 0's event,
    // under the same hashes — one shape, one rule, every restated field.
    expect(first.tools !== undefined && isStated(first.tools)).toBe(true)
    expect(second.systemPrompt).toStrictEqual({
      hash: systemPromptHash('be brief'),
      seq: assembled[0]?.seq,
    })
    expect(second.tools).toStrictEqual({ hash: first.tools?.hash, seq: assembled[0]?.seq })
  })

  it('gives every tool.call.started an idempotency key, derived from the call', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler } = echoTool()
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])
    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    const events = await runEvents(store, result)
    const started = events.filter((event) => event.type === 'tool.call.started')
    expect(started).toHaveLength(1)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const intent = started[0]?.payload as ToolCallStartedPayload
    expect(intent.idempotencyKey).toBe(
      idempotencyKey({ runId: result.runId, stepIndex: 0, toolCallId: 'call_1' }),
    )
    expect(intent.effectful).toBe(false)
    expect(started[0]?.toolCallId).toBe('call_1')
  })

  it('denies a tool nothing declared, and tells the model so', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([
      { toolCalls: [{ ...CALL_ONE, name: 'not_a_tool' }] },
      { deltas: [{ kind: 'output', text: 'sorry' }] },
    ])
    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([echoTool().handler]),
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    const events = await runEvents(store, result)
    expect(types(events)).toContain('tool.call.denied')
    expect(types(events)).not.toContain('tool.call.started')

    // The model still gets an answer. A call with no result is a transcript a
    // provider refuses, and a model that cannot see its mistake cannot fix it.
    const tree = await foldStream(store, conversation.stream)
    const answer = [...tree.nodes.values()].find((node) => node.role === 'tool')
    expect(answer?.isError).toBe(true)
    expect(answer?.parts[0]).toMatchObject({ kind: 'inline' })
  })

  it('records a tool that throws as failed, and keeps going', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const angry: ToolHandler = {
      ...echoTool().handler,
      run() {
        throw new ToolError('rate-limited', 'slow down', { retriable: true })
      },
    }
    const adapter = fakeModel([
      { toolCalls: [CALL_ONE] },
      { deltas: [{ kind: 'output', text: 'ok' }] },
    ])
    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([angry]),
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    const events = await runEvents(store, result)
    expect(types(events)).toContain('tool.call.failed')
    const failed = events.find((event) => event.type === 'tool.call.failed')
    expect(failed?.payload).toMatchObject({ code: 'rate-limited', retriable: true })
    expect(result.stepCount).toBe(2)
  })

  it('stops at maxSteps rather than looping forever', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    // One script, repeated: the model asks for a tool every single time.
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }])
    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([echoTool().handler]),
      assembly: { budgetLimit: 100_000, maxSteps: 3 },
    })

    if (result.ok) throw new Error('it should have given up')
    expect(result.code).toBe('max-steps')
    expect(adapter.sent).toHaveLength(3)
  })

  it('offers the registry’s declarations when the config names none', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      tools: toolRegistry([echoTool().handler]),
    })
    if (result.ok !== true) {
      throw new Error(result.ok === false ? result.message : 'the run unexpectedly suspended')
    }

    const assembled = (await runEvents(store, result)).find(
      (event) => event.type === 'context.assembled',
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.toolSchemaVersions).toStrictEqual(['echo@1'])
  })
})

describe('resume', () => {
  it('sees nothing owed after a clean run', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [CALL_ONE] }, {}]),
      tools: toolRegistry([echoTool().handler]),
    })

    const state = reconcile(result.runId, await runEvents(store, result))
    expect(state.finished).toBe(true)
    expect(state.dangling).toStrictEqual([])
    expect(state.lastStepIndex).toBe(1)
  })

  it('names a started call with no outcome, and how to reconcile it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [CALL_ONE] }, {}]),
      tools: toolRegistry([echoTool().handler]),
    })

    // The crash: everything from `tool.call.completed` onward is gone, which is
    // exactly what gets lost when a batch of buffered events never reaches
    // disk because the process died mid-step.
    const events = await runEvents(store, result)
    const cut = events.findIndex((event) => event.type === 'tool.call.completed')
    const state = reconcile(result.runId, events.slice(0, cut))

    expect(state.finished).toBe(false)
    expect(state.dangling).toHaveLength(1)
    // Not effectful, so running it again costs nothing but time.
    expect(state.dangling[0]?.reconciliation).toBe('re-execute')
    expect(state.dangling[0]?.toolCallId).toBe('call_1')
  })

  it('branches on the declaration as it was, not as it is now', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler } = echoTool(RISKY_ECHO)
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [CALL_ONE] }, {}]),
      tools: toolRegistry([handler]),
    })

    const events = await runEvents(store, result)
    const cut = events.findIndex((event) => event.type === 'tool.call.completed')
    const state = reconcile(result.runId, events.slice(0, cut))

    // Effectful, and the tool doesn't honor the idempotency key, so retrying it
    // could run the effect twice. Don't retry, don't guess — report the
    // outcome as unknown and let a human look.
    expect(state.dangling[0]?.reconciliation).toBe('unknown-outcome')
    expect(state.dangling[0]?.idempotencyKey).toMatch(/^whorl_/)
  })
})

describe('a turn with a declared slot', () => {
  const OPEN_FILES: SlotDeclaration = {
    name: 'open-files',
    shape: 'set',
    member: 'value',
    scope: 'conversation',
    addBy: ['model', 'user'],
    removeBy: ['user'],
    onRemoved: 'tombstone',
  }

  it('shows a slot member’s text to the model, and records it on context.assembled', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)

    const add: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'a.ts',
      member: { kind: 'value', value: inlineText('contents of a') },
    }
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      add,
      USER,
      resolverRegistry([]),
    )

    const adapter = fakeModel()
    const result = await take(store, conversation, causedBy, {
      adapter,
      slots: { declarations: [OPEN_FILES] },
    })
    expect(result.ok).toBe(true)

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(
      recipe.slots !== undefined && isStated(recipe.slots) ? recipe.slots.value : undefined,
    ).toStrictEqual([
      {
        slot: 'open-files',
        members: [{ key: 'a.ts', member: { kind: 'value', value: inlineText('contents of a') } }],
      },
    ])

    // The renderer saw it too, not just the recipe.
    const body = new TextDecoder().decode(adapter.sent[0]?.body)
    expect(body).toContain('contents of a')
  })
})
