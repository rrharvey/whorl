import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import { foldStream } from '../conversation/fold.js'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type DurableEvent,
  type EventId,
} from '../events/index.js'
import type { ToolCall } from '../conversation/index.js'
import { toolCallId } from '../events/index.js'
import { StreamDestroyedError, type ConversationScope, type StorageDriver } from '../log/index.js'
import { type SlotDeclaration, type SlotOperation } from '../slots/index.js'
import { emptySlotState } from '../slots/fold.js'
import {
  idempotencyKey,
  toolRegistry,
  type ToolArguments,
  type ToolContext,
  type ToolDeclaration,
  type ToolHandler,
  type ToolResult,
} from '../tools/index.js'
import { ToolError } from '../tools/execute.js'
import { SqliteDriver } from '../sqlite/index.js'
import { tool } from '../agent/tool.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { CompactionOutcome } from './compaction.js'
import { inlineText, renderedHash } from './content.js'
import { systemPromptHash } from './default.js'
import {
  hasValue,
  isStated,
  type ContextAssembledPayload,
  type FixtureProvenance,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type ToolCallStartedPayload,
  TOOL_PROGRESS,
  type ToolProgress,
  type TransientRunEvent,
} from './events.js'
import type { Fulfilment, FulfilmentRequest, ToolFulfiller } from './fulfil.js'
import { fakeModel, type FakeModel } from './fake-model.js'
import { proposalHookRegistry, type ProposalHook } from './hook.js'
import {
  CONVERSATION_DELETED,
  OTHER_AGENT,
  runTurn,
  type TurnRequest,
  type TurnResult,
} from './loop.js'
import { readStatement } from './statement.js'
import type { ModelAdapter } from './model.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import type { ProviderRequest, RenderInput, Renderer, ModelSettings } from './render.js'
import { addProviderOptions } from './provider-options.js'
import { resolverRegistry, type Resolver } from './resolver.js'
import { appendSlotOperation, type AppendSlotOperationResult } from './state-writer.js'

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

const MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 64 }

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
            .map((part) => {
              if (part.kind === 'text' || part.kind === 'data') return part.text
              return part.kind === 'tool-result' ? part.content : part.kind
            })
            .join(''),
        })),
        modelSettings: input.modelSettings,
        tools: input.tools.map((declared) => declared.name),
      }),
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
  /** Usually a {@link FakeModel}; any adapter does, for a test that needs one with behaviour. */
  readonly adapter?: ModelAdapter
  readonly assembly?: TurnRequest['assembly']
  readonly sink?: TurnRequest['sink']
  readonly renderer?: Renderer
  readonly modelSettings?: ModelSettings
  readonly tools?: TurnRequest['tools']
  readonly slots?: TurnRequest['slots']
  readonly hooks?: TurnRequest['hooks']
  readonly blobStatementsOver?: TurnRequest['blobStatementsOver']
  readonly fulfiller?: TurnRequest['fulfiller']
  readonly eval?: TurnRequest['eval']
  readonly agent?: TurnRequest['agent']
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
    modelSettings: over.modelSettings ?? MODEL_SETTINGS,
    assembly: over.assembly ?? { budgetLimit: 100_000 },
    ...(over.tools === undefined ? {} : { tools: over.tools }),
    ...(over.slots === undefined ? {} : { slots: over.slots }),
    ...(over.hooks === undefined ? {} : { hooks: over.hooks }),
    ...(over.blobStatementsOver === undefined
      ? {}
      : { blobStatementsOver: over.blobStatementsOver }),
    ...(over.fulfiller === undefined ? {} : { fulfiller: over.fulfiller }),
    ...(over.eval === undefined ? {} : { eval: over.eval }),
    ...(over.agent === undefined ? {} : { agent: over.agent }),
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
  it('writes the events of a turn, in order, across two streams', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)

    expect(result.status).toBe('completed')
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    // The conversation stream gets the assistant message, bracketed by the
    // run's status markers.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual([
      'message.appended',
      'run.status.changed',
      'message.appended',
      'run.status.changed',
    ])
  })

  it('the status markers name the run and say what it is doing', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)

    expect(result.status).toBe('completed')
    const markers = (await readStream(store, conversation.stream)).filter(
      (event) => event.type === 'run.status.changed',
    )
    expect(markers.map((event) => event.payload)).toStrictEqual([
      { runId: result.runId, status: 'running' },
      { runId: result.runId, status: 'finished' },
    ])
  })

  it('a sub-agent run writes no status markers on the conversation', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await runTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system', causedBy },
      renderer: jsonRenderer,
      adapter: fakeModel(),
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      parentRunId: runId('run_parent'),
      now: () => 1_770_000_000_000,
    })

    expect(result.status).toBe('completed')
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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
    expect(assembled?.v).toBe(2)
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
    // Seq 1 is the user message, 2 the run's `running` marker, 3 the answer.
    expect(result.status === 'completed' && result.seq).toBe(3)
  })
})

/** A transient event the model's own output makes, which leaves out a tool's progress. */
type ModelDelta = Exclude<TransientRunEvent, ToolProgress>

describe('deltas', () => {
  it('reach the sink anchored on the request, gap-free, with no seq', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const seen: ModelDelta[] = []
    const adapter = fakeModel({
      deltas: [
        { kind: 'output', text: 'a' },
        { kind: 'reasoning', text: 'b' },
        { kind: 'output', text: 'c' },
      ],
    })
    const result = await take(store, conversation, causedBy, {
      adapter,
      sink: (event) => {
        if (event.type !== TOOL_PROGRESS) seen.push(event)
      },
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

    expect(result.status).toBe('failed')
    expect(types(await runEvents(store, result))).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.failed',
      'step.failed',
      'run.failed',
    ])

    if (result.status !== 'failed') throw new Error('the stream should have broken')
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

    expect(result.status).toBe('failed')
    // An empty assistant turn would be a message that never happened — only
    // the user message and the run's status markers land.
    expect(types(await readStream(store, conversation.stream))).toStrictEqual([
      'message.appended',
      'run.status.changed',
      'run.status.changed',
    ])
  })
})

describe('a request the adapter retried', () => {
  const RETRY = {
    code: 'rate_limit_error',
    message: 'rate limited',
    status: 429,
    retryAfterMs: 1200,
    delayMs: 1200,
  }

  it('stages one `model.request.retried` per attempt, then counts them on the response', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel({
      retries: [RETRY, { code: 'overloaded_error', message: 'overloaded', delayMs: 500 }],
    })
    const result = await take(store, conversation, causedBy, { adapter })

    expect(result.status).toBe('completed')
    const events = await runEvents(store, result)
    expect(types(events)).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.request.retried',
      'model.request.retried',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])

    const retried = events.filter((event) => event.type === 'model.request.retried')
    expect(retried.map((event) => event.payload)).toStrictEqual([
      { attempt: 1, ...RETRY },
      { attempt: 2, code: 'overloaded_error', message: 'overloaded', delayMs: 500 },
    ])
    // The service refused and the framework tried again. The model did nothing.
    expect(retried[0]?.initiator).toBe('system')

    const completed = events.find((event) => event.type === 'model.response.completed')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = completed?.payload as ModelResponseCompletedPayload | undefined
    expect(payload?.retries).toBe(2)
  })

  it('counts the retries on a response that still failed', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel({
      retries: [RETRY],
      deltas: [{ kind: 'output', text: 'a' }],
      failAfter: 0,
      failure: { code: 'overloaded_error', message: 'still overloaded', retriable: true },
    })
    const result = await take(store, conversation, causedBy, { adapter })

    expect(result.status).toBe('failed')
    const events = await runEvents(store, result)
    const failed = events.find((event) => event.type === 'model.response.failed')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = failed?.payload as ModelResponseFailedPayload | undefined
    expect(payload?.retries).toBe(1)
  })

  it('leaves the count off entirely when nothing was retried', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)

    const events = await runEvents(store, result)
    const completed = events.find((event) => event.type === 'model.response.completed')
    expect(completed).toBeDefined()
    // Absent rather than zero. The event never states a fact it has no need to.
    const payload: unknown = completed?.payload
    expect(typeof payload === 'object' && payload !== null && 'retries' in payload).toBe(false)
  })
})

describe('the hard limit', () => {
  it('fails the step, and writes `context.assembled` anyway', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store, 'x'.repeat(400))
    const result = await take(store, conversation, causedBy, { assembly: { budgetLimit: 4 } })

    if (result.status !== 'failed') throw new Error('the limit should have stopped it')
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

describe('a provider option Whorl controls', () => {
  it('fails the step by name, and never calls the model', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel()
    const renderer: Renderer = {
      ...jsonRenderer,
      render(input) {
        addProviderOptions({}, jsonRenderer.providerId, input.modelSettings, { top_p: 'use topP' })
        return jsonRenderer.render(input)
      },
    }
    const result = await take(store, conversation, causedBy, {
      adapter,
      renderer,
      modelSettings: {
        maxOutputTokens: 64,
        providerOptions: { [jsonRenderer.providerId]: { top_p: 0.5 } },
      },
    })
    if (result.status !== 'failed') throw new Error('the option should have stopped it')
    expect(result.code).toBe('provider-option-reserved')
    expect(types(await runEvents(store, result))).toContain('step.failed')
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

    if (result.status !== 'failed') throw new Error('the fork should have won')
    expect(result.code).toBe('stale-head')
    const events = types(await runEvents(store, result))
    expect(events).toContain('model.response.completed')
    expect(events.at(-1)).toBe('run.failed')
    // The answer had nowhere to go, so no assistant node exists.
    const tree = await foldStream(store, conversation.stream)
    expect([...tree.nodes.values()].every((node) => node.role === 'user')).toBe(true)
  })
})

describe('the agent a run is', () => {
  it('names the agent on run.started', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, { agent: 'weather' })
    const started = (await runEvents(store, result)).find((event) => event.type === 'run.started')
    expect(started?.payload).toStrictEqual({ runKind: 'conversation', agent: 'weather' })
  })

  it('refuses a conversation bound to another agent, and opens no run stream', async () => {
    const store = driver()
    const conversation = await openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const sent = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('remember milk')],
      agent: 'notes',
    })
    if (!sent.ok) throw new Error('setup failed')

    const result = await take(store, conversation, sent.eventId, { agent: 'weather' })

    expect(result).toMatchObject({ status: 'failed', code: OTHER_AGENT })
    expect(await store.listStreams(SCOPE)).toStrictEqual([{ scope: 'conversation', ...SCOPE }])
  })
})

describe('a deleted conversation', () => {
  it('refuses to start a run, and opens no run stream', async () => {
    // Opening one would mint a fresh stream under a conversation that is on
    // its way out — and after destruction that stream would be the only thing
    // left, bringing the conversation back into every listing.
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    await conversation.markDeleted({ ...USER, reason: 'user-request' })

    const result = await take(store, conversation, causedBy)

    expect(result.status).toBe('failed')
    expect(result).toMatchObject({ code: CONVERSATION_DELETED })
    const streams = await store.listStreams(SCOPE)
    expect(streams).toStrictEqual([{ scope: 'conversation', ...SCOPE }])
  })

  it('fails the step when the conversation is deleted while the model answers', async () => {
    // The freeze stops new work, but a run already in flight only finds out
    // when its next conversation write is refused. It says what happened
    // rather than blaming a fork nobody made.
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const deleteMidFlight: ModelAdapter = {
      providerId: 'fake',
      send: async (request, options) => {
        await conversation.markDeleted({ ...USER, reason: 'user-request' })
        return fakeModel().send(request, options)
      },
    }

    const result = await take(store, conversation, causedBy, { adapter: deleteMidFlight })

    expect(result).toMatchObject({ status: 'failed', code: CONVERSATION_DELETED })
    // The run's own stream still records why it stopped. That stream is going
    // too, but not until every registered reader has folded it.
    const events = await runEvents(store, result)
    expect(types(events)).toContain('run.failed')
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
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 1000 },
    })

    if (result.status !== 'failed') throw new Error('there was nothing to assemble')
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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

  // A config with no type checking can return any of these from `run`.
  it.each([
    ['a plain object', { city: 'Chicago', temp: 18 }, '{"city":"Chicago","temp":18}'],
    ['a number', 18, '18'],
    ['an array', ['sun', 'rain'], '["sun","rain"]'],
    ['content that is an object', { content: { temp: 18 } }, '{"temp":18}'],
    ['nothing', undefined, 'The tool ran and returned nothing.'],
    ['null', null, 'The tool ran and returned nothing.'],
  ])('sends the model text when a tool returns %s', async (_, returned, text) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the wrong type is what this test is about
    const untyped = (): ToolResult => returned as unknown as ToolResult
    const check = async (handler: ToolHandler): Promise<void> => {
      const store = driver()
      const { conversation, causedBy } = await asked(store)
      const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

      const result = await take(store, conversation, causedBy, {
        adapter,
        tools: toolRegistry([handler]),
      })

      expect(result.status).toBe('completed')
      const completed = (await runEvents(store, result)).find(
        (event) => event.type === 'tool.call.completed',
      )
      expect(completed?.payload).toMatchObject({ result: { data: text }, isError: false })
      const body: unknown = JSON.parse(new TextDecoder().decode(adapter.sent[1]?.body))
      expect(body).toMatchObject({
        blocks: [
          { role: 'system' },
          { role: 'user' },
          { role: 'assistant' },
          { role: 'tool', text },
        ],
      })
    }
    // A handler written by hand, and one built with `tool`.
    await check({ declaration: ECHO, run: untyped })
    await check(tool({ ...ECHO_SHAPE, run: untyped }))
  })

  it('fails the call, and not the turn, when what a tool returned has no JSON form', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const handler: ToolHandler = {
      declaration: ECHO,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the wrong type is what this test is about
      run: () => ({ total: 1n }) as unknown as ToolResult,
    }
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [CALL_ONE] }, {}]),
      tools: toolRegistry([handler]),
    })

    expect(result.status).toBe('completed')
    const failed = (await runEvents(store, result)).find(
      (event) => event.type === 'tool.call.failed',
    )
    expect(failed?.payload).toMatchObject({
      code: 'tool-failed',
      message: expect.stringContaining('echo ran, but what it returned cannot be turned into text'),
    })
  })

  it('tells the handler whose turn it serves, and the path it was asked from', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store, 'find my notes')
    const seen: ToolContext[] = []
    const handler: ToolHandler = {
      declaration: ECHO,
      run: (_args, context) => {
        seen.push(context)
        return { content: 'ok' }
      },
    }
    const callTwo: ToolCall = { ...CALL_ONE, toolCallId: toolCallId('call_2') }
    const adapter = fakeModel([{ toolCalls: [CALL_ONE, callTwo] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    expect(seen).toHaveLength(2)
    for (const context of seen) {
      expect(context.scope).toStrictEqual(SCOPE)
      expect(context.runId).toBe(result.runId)
      expect(context.principal).toBe(USER.principal)
    }
    // The first call sees the question and the answer that asked. The second
    // also sees the first call's result, which landed before it started.
    const [first, second] = seen
    expect(first?.path.map((message) => message.role)).toStrictEqual(['user', 'assistant'])
    expect(second?.path.map((message) => message.role)).toStrictEqual(['user', 'assistant', 'tool'])
    const question = first?.path.findLast((message) => message.role === 'user')
    expect(question?.parts[0]).toMatchObject({ kind: 'inline', data: 'find my notes' })
    // Copies of the tree's nodes, with only the fields the type names.
    expect(Object.keys(first?.path[0] ?? {}).toSorted()).toStrictEqual(['nodeId', 'parts', 'role'])
    // The tool fields, so a handler can match a result to the call that asked.
    expect(second?.path[1]?.toolCalls).toStrictEqual([
      { toolCallId: 'call_1', name: CALL_ONE.name },
      { toolCallId: 'call_2', name: callTwo.name },
    ])
    expect(second?.path[2]).toMatchObject({ role: 'tool', toolCallId: 'call_1' })
    expect(first?.path[1]?.nodeId).toBe(
      [...(await foldStream(store, conversation.stream)).nodes.values()][1]?.nodeId,
    )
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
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

    if (result.status !== 'failed') throw new Error('it should have given up')
    expect(result.code).toBe('max-steps')
    expect(adapter.sent).toHaveLength(3)
  })

  it('offers the registry’s declarations when the config names none', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      tools: toolRegistry([echoTool().handler]),
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    const assembled = (await runEvents(store, result)).find(
      (event) => event.type === 'context.assembled',
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.toolSchemaVersions).toStrictEqual(['echo@1'])
  })
})

/** The same echo tool, but one a client somewhere else is supposed to run. */
const CLIENT_ECHO: ToolDeclaration = {
  ...ECHO_SHAPE,
  effectful: false,
  clientSide: true,
}

const FIXTURE: FixtureProvenance = {
  sourceRunId: runId('run_source'),
  sourceToolCallId: toolCallId('call_source'),
  matchTier: 'exact',
}

/** A fulfiller that answers everything the same way, and keeps what it was asked. */
function fulfilling(answer: Fulfilment): {
  readonly fulfiller: ToolFulfiller
  readonly requests: FulfilmentRequest[]
} {
  const seen: FulfilmentRequest[] = []
  return {
    fulfiller: {
      fulfil(request: FulfilmentRequest): Fulfilment {
        seen.push(request)
        return answer
      },
    },
    requests: seen,
  }
}

const REPLAYED: Fulfilment = {
  kind: 'result',
  result: { content: 'echo: recorded' },
  fixture: FIXTURE,
}

/** A tool that answers, and ends the turn with `text` when the arguments say `end`. */
function endingTool(text: string): ToolHandler {
  const run = (args: ToolArguments): ToolResult =>
    args['say'] === 'end'
      ? { content: 'nothing to search', endTurn: { text } }
      : { content: `echo: ${String(args['say'])}` }
  return { declaration: { ...ECHO_SHAPE, effectful: false }, run }
}

const CALL_END: ToolCall = {
  toolCallId: toolCallId('call_end'),
  name: 'echo',
  arguments: inlineText('{"say":"end"}', ['tool-io'], 'application/json'),
}

describe('a tool result that ends the turn', () => {
  it('completes the run with the host’s text, and no second model call', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    // A second script is there to be refused: the run must never ask for it.
    const adapter = fakeModel([
      { toolCalls: [CALL_END] },
      { deltas: [{ kind: 'output', text: 'no' }] },
    ])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([endingTool('That is not something I can help with.')]),
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    expect(adapter.sent).toHaveLength(1)
    expect(result.stepCount).toBe(1)
    expect(result.endedBy).toBe(CALL_END.toolCallId)
    const events = await runEvents(store, result)
    expect(types(events)).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'tool.call.requested',
      'tool.call.started',
      'tool.call.completed',
      'step.completed',
      'run.completed',
    ])
    const completed = events.find((event) => event.type === 'tool.call.completed')
    expect(completed?.payload).toMatchObject({
      endTurn: { kind: 'inline', data: 'That is not something I can help with.' },
    })
    expect(events.at(-1)?.payload).toStrictEqual({ stepCount: 1, endedBy: 'call_end' })

    // The tool node keeps the result the model would read, and the answer is
    // an assistant node that names the call it came from.
    const tree = await foldStream(store, conversation.stream)
    const nodes = [...tree.nodes.values()]
    expect(nodes.map((node) => node.role)).toStrictEqual(['user', 'assistant', 'tool', 'assistant'])
    expect(nodes[2]?.parts[0]).toMatchObject({ data: 'nothing to search' })
    expect(nodes[3]).toMatchObject({
      fromToolCall: 'call_end',
      parts: [
        { kind: 'inline', tags: ['model-output'], data: 'That is not something I can help with.' },
      ],
    })
    expect(nodes[3]?.toolCallId).toBeUndefined()
    expect(tree.head).toBe(result.head)
    const appends = (await readStream(store, conversation.stream)).filter(
      (event) => event.type === 'message.appended',
    )
    expect(appends.map((event) => event.initiator)).toStrictEqual([
      'user',
      'model',
      'model',
      'system',
    ])
  })

  it('runs every call in the step, and the first one that offers an answer wins', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const secondEnd: ToolCall = { ...CALL_END, toolCallId: toolCallId('call_end_2') }
    const adapter = fakeModel([{ toolCalls: [CALL_ONE, CALL_END, secondEnd] }])
    const handler: ToolHandler = {
      declaration: { ...ECHO_SHAPE, effectful: false },
      run: (args, context): ToolResult =>
        args['say'] === 'end'
          ? { content: 'done', endTurn: { text: `answer from ${context.toolCallId}` } }
          : { content: 'echo' },
    }

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
    })
    if (result.status !== 'completed') throw new Error('the run should have completed')

    expect(adapter.sent).toHaveLength(1)
    expect(result.endedBy).toBe('call_end')
    const events = await runEvents(store, result)
    expect(events.filter((event) => event.type === 'tool.call.completed')).toHaveLength(3)
    const tree = await foldStream(store, conversation.stream)
    const nodes = [...tree.nodes.values()]
    expect(nodes.map((node) => node.role)).toStrictEqual([
      'user',
      'assistant',
      'tool',
      'tool',
      'tool',
      'assistant',
    ])
    expect(nodes.at(-1)?.parts[0]).toMatchObject({ data: 'answer from call_end' })
  })

  it('completes on the last step maxSteps allows, because no further step is taken', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [CALL_END] }])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([endingTool('fixed')]),
      assembly: { budgetLimit: 100_000, maxSteps: 1 },
    })

    expect(result.status).toBe('completed')
  })

  it('ends a replayed run the same way, when the fulfiller’s result carries the answer', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { fulfiller } = fulfilling({
      kind: 'result',
      result: { content: 'nothing to search', endTurn: { text: 'recorded answer' } },
      fixture: FIXTURE,
    })
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([echoTool().handler]),
      fulfiller,
    })
    if (result.status !== 'completed') throw new Error('the run should have completed')

    expect(adapter.sent).toHaveLength(1)
    expect(result.endedBy).toBe('call_1')
    const tree = await foldStream(store, conversation.stream)
    expect(tree.nodes.get(result.head)?.parts[0]).toMatchObject({ data: 'recorded answer' })
  })

  it('leaves a turn whose results offer nothing to the model, as before', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([endingTool('unused')]),
    })
    if (result.status !== 'completed') throw new Error('the run should have completed')

    expect(adapter.sent).toHaveLength(2)
    expect(result.endedBy).toBeUndefined()
    const events = await runEvents(store, result)
    expect(events.at(-1)?.payload).toStrictEqual({ stepCount: 2 })
  })
})

describe('a turn with a fulfiller', () => {
  it('answers the call from the fulfiller, and the registered handler never runs', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler, calls } = echoTool()
    const { fulfiller, requests: seen } = fulfilling(REPLAYED)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    // The same three events a live call writes, in the same order.
    const events = await runEvents(store, result)
    expect(types(events).slice(5, 8)).toStrictEqual([
      'tool.call.requested',
      'tool.call.started',
      'tool.call.completed',
    ])
    const completed = events.find((event) => event.type === 'tool.call.completed')
    expect(completed?.payload).toMatchObject({
      isError: false,
      fulfilledBy: { kind: 'system', fixture: FIXTURE },
    })
    expect(calls).toStrictEqual([])

    // Parsed once by the loop, and the declaration comes along.
    expect(seen).toHaveLength(1)
    expect(seen[0]?.arguments).toStrictEqual({ say: 'hi' })
    expect(seen[0]?.declaration.name).toBe('echo')
    expect(seen[0]?.stepIndex).toBe(0)
    expect(seen[0]?.idempotencyKey).toBe(
      idempotencyKey({ runId: result.runId, stepIndex: 0, toolCallId: 'call_1' }),
    )

    // And the model sees the replayed answer, not the handler's.
    const tree = await foldStream(store, conversation.stream)
    const answer = [...tree.nodes.values()].find((node) => node.role === 'tool')
    expect(answer?.parts[0]).toMatchObject({ kind: 'inline', data: 'echo: recorded' })
  })

  it('a tool that changes the world is answered, never executed', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler, calls } = echoTool(RISKY_ECHO)
    const { fulfiller } = fulfilling(REPLAYED)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    expect(calls).toStrictEqual([])
    const events = await runEvents(store, result)
    const started = events.find((event) => event.type === 'tool.call.started')
    // The intent record still says what the declaration says today, and the
    // call still crossed the barrier before anything was allowed to happen.
    expect(started?.payload).toMatchObject({ effectful: true, honorsIdempotencyKey: false })
    expect(events.find((event) => event.type === 'tool.call.completed')?.payload).toMatchObject({
      fulfilledBy: { kind: 'system' },
    })
  })

  it('turns a fulfiller’s failure into tool.call.failed, and the run carries on', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler, calls } = echoTool()
    const { fulfiller } = fulfilling({
      kind: 'failure',
      failure: { code: 'fixture-missing', message: 'nothing recorded for these arguments' },
      fixture: FIXTURE,
    })
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    // A miss is an answer, not a reason to go and run the real thing.
    expect(calls).toStrictEqual([])
    const events = await runEvents(store, result)
    expect(types(events)).toContain('tool.call.failed')
    expect(types(events)).not.toContain('tool.call.completed')
    expect(events.find((event) => event.type === 'tool.call.failed')?.payload).toMatchObject({
      code: 'fixture-missing',
      fulfilledBy: { kind: 'system', fixture: FIXTURE },
    })
    expect(result.stepCount).toBe(2)

    const tree = await foldStream(store, conversation.stream)
    const answer = [...tree.nodes.values()].find((node) => node.role === 'tool')
    expect(answer?.isError).toBe(true)
  })

  it('answers a client-side tool instead of suspending on it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { fulfiller } = fulfilling(REPLAYED)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      assembly: { budgetLimit: 100_000, tools: [CLIENT_ECHO] },
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    const events = await runEvents(store, result)
    expect(types(events)).not.toContain('run.paused')
    expect(types(events)).toContain('tool.call.completed')
  })

  it('answers a declared tool that has no handler at all, rather than denying it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { fulfiller } = fulfilling(REPLAYED)
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      // Declared to the model, registered nowhere. A replay needs no handlers.
      assembly: { budgetLimit: 100_000, tools: [ECHO] },
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    const events = await runEvents(store, result)
    expect(types(events)).not.toContain('tool.call.denied')
    expect(types(events)).toContain('tool.call.completed')
  })

  it('still denies a tool nothing declared, without asking the fulfiller', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { fulfiller, requests: seen } = fulfilling(REPLAYED)
    const adapter = fakeModel([{ toolCalls: [{ ...CALL_ONE, name: 'not_a_tool' }] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([echoTool().handler]),
      fulfiller,
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    const events = await runEvents(store, result)
    expect(types(events)).toContain('tool.call.denied')
    expect(types(events)).not.toContain('tool.call.started')
    expect(seen).toStrictEqual([])
  })

  it('records the run as an eval, with what it is an eval of', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const provenance = {
      sourceRunId: runId('run_source'),
      sourceConversationId: conversationId('conv_source'),
    }
    const result = await take(store, conversation, causedBy, { eval: provenance })

    const started = (await runEvents(store, result)).find((event) => event.type === 'run.started')
    expect(started?.payload).toStrictEqual({ runKind: 'eval', eval: provenance })
  })
})

describe('a turn with no fulfiller', () => {
  it('runs the handler and records the result as the tool’s own', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler, calls } = echoTool()
    const adapter = fakeModel([{ toolCalls: [CALL_ONE] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([handler]),
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    expect(calls).toHaveLength(1)
    const completed = (await runEvents(store, result)).find(
      (event) => event.type === 'tool.call.completed',
    )
    expect(completed?.payload).toMatchObject({ fulfilledBy: { kind: 'tool' } })
    expect(completed?.payload).not.toHaveProperty('fulfilledBy.fixture')
  })

  it('records the run as a conversation, with no eval block', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy)

    const started = (await runEvents(store, result)).find((event) => event.type === 'run.started')
    expect(started?.payload).toStrictEqual({ runKind: 'conversation' })
  })

  it('denies a client-side call whose arguments never parsed, rather than pausing on it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([
      { toolCalls: [{ ...CALL_ONE, arguments: inlineText('{"say":', ['tool-io']) }] },
      {},
    ])

    const result = await take(store, conversation, causedBy, {
      adapter,
      assembly: { budgetLimit: 100_000, tools: [CLIENT_ECHO] },
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    // A client handed arguments it cannot parse can only wait out the
    // suspension timeout, so the loop says no here instead.
    const events = await runEvents(store, result)
    expect(types(events)).not.toContain('run.paused')
    expect(events.find((event) => event.type === 'tool.call.denied')?.payload).toMatchObject({
      code: 'unparsable-arguments',
    })
  })

  it('reports unparsable arguments even when the tool has no handler either', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([
      { toolCalls: [{ ...CALL_ONE, arguments: inlineText('{"say":', ['tool-io']) }] },
      {},
    ])

    const result = await take(store, conversation, causedBy, {
      adapter,
      assembly: { budgetLimit: 100_000, tools: [ECHO] },
    })
    if (result.status !== 'completed') {
      throw new Error(
        result.status === 'failed' ? result.message : 'the run unexpectedly suspended',
      )
    }

    // Two things are wrong at once — arguments that never parsed, and a tool
    // with nothing behind it. The arguments are named, because that is the one
    // the model can do something about.
    const events = await runEvents(store, result)
    expect(events.find((event) => event.type === 'tool.call.denied')?.payload).toMatchObject({
      code: 'unparsable-arguments',
    })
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
    expect(result.status).toBe('completed')

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(
      recipe.slots !== undefined && hasValue(recipe.slots) ? recipe.slots.value : undefined,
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

function throwingHook(id: string, bestEffort: boolean, reason: string): ProposalHook {
  return {
    id,
    version: 'test@1',
    bestEffort,
    async run() {
      throw new Error(reason)
    },
  }
}

/**
 * Stands in for a live index a real retrieval hook would call — a network
 * fetch, a search service. The point is that this runs impure, host-side
 * code, and nothing here is part of the framework's own contract.
 */
async function queryLiveIndex(): Promise<{ ref: string; versionId: string }> {
  return { ref: 'ticket://whorl-42', versionId: 'v7' }
}

describe('pre-assembly hooks', () => {
  const OPEN_FILES: SlotDeclaration = {
    name: 'open-files',
    shape: 'set',
    member: 'value',
    scope: 'conversation',
    addBy: ['model', 'user'],
    removeBy: ['user'],
    onRemoved: 'tombstone',
  }

  it('a hook’s proposed write lands before decide, and shows up in the same step’s context.assembled', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)

    let proposed: AppendSlotOperationResult | undefined
    const hook: ProposalHook = {
      id: 'seed-files',
      version: 'test@1',
      async run(ctx) {
        proposed = await ctx.propose({
          op: 'state.add',
          slot: 'open-files',
          scope: 'conversation',
          // `open-files` only allows `model`/`user` to add — this is the
          // slot operation's own semantic actor, distinct from the
          // `system` initiator every hook-produced *event* carries.
          initiator: 'model',
          key: 'a.ts',
          member: { kind: 'value', value: inlineText('contents of a') },
        })
      },
    }

    const result = await take(store, conversation, causedBy, {
      slots: { declarations: [OPEN_FILES] },
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('completed')
    expect(proposed?.ok).toBe(true)

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(
      recipe.slots !== undefined && hasValue(recipe.slots) ? recipe.slots.value : undefined,
    ).toStrictEqual([
      {
        slot: 'open-files',
        members: [{ key: 'a.ts', member: { kind: 'value', value: inlineText('contents of a') } }],
      },
    ])
    expect(recipe.proposalHookVersions).toStrictEqual([
      {
        hookId: 'seed-files',
        hookVersion: 'test@1',
        emittedEventIds: [proposed?.ok === true ? proposed.eventId : undefined],
      },
    ])
  })

  it('a hook’s write to a `scope: run` slot reaches the model through runTurn, and is invisible to a second run on the same conversation', async () => {
    const RUN_FILES: SlotDeclaration = {
      name: 'run-files',
      shape: 'set',
      member: 'value',
      scope: 'run',
      addBy: ['model', 'user'],
      removeBy: ['user'],
      onRemoved: 'tombstone',
    }
    const hook: ProposalHook = {
      id: 'seed-run-files',
      version: 'test@1',
      async run(ctx) {
        await ctx.propose({
          op: 'state.add',
          slot: 'run-files',
          scope: 'run',
          initiator: 'model',
          key: 'a.ts',
          member: { kind: 'value', value: inlineText('run-scoped contents') },
        })
      },
    }

    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel()
    const result = await take(store, conversation, causedBy, {
      adapter,
      slots: { declarations: [RUN_FILES] },
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('completed')

    // Reaches the actual rendered bytes, not just the recorded recipe.
    const body = new TextDecoder().decode(adapter.sent[0]?.body)
    expect(body).toContain('run-scoped contents')

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(
      recipe.slots !== undefined && hasValue(recipe.slots) ? recipe.slots.value : undefined,
    ).toStrictEqual([
      {
        slot: 'run-files',
        members: [
          { key: 'a.ts', member: { kind: 'value', value: inlineText('run-scoped contents') } },
        ],
      },
    ])

    // A second, later run on the same conversation has its own stream and
    // never sees a `scope: 'run'` write from a run that isn't its own.
    const secondAdapter = fakeModel()
    const secondResult = await take(store, conversation, causedBy, {
      adapter: secondAdapter,
      slots: { declarations: [RUN_FILES] },
    })
    expect(secondResult.status).toBe('completed')
    const secondBody = new TextDecoder().decode(secondAdapter.sent[0]?.body)
    expect(secondBody).not.toContain('run-scoped contents')
  })

  it('records a proposal-hook-skipped deviation for a bestEffort hook that throws, and the step still completes', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const hook = throwingHook('flaky', true, 'transient failure')

    const result = await take(store, conversation, causedBy, {
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('completed')

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.deviations).toContainEqual({
      kind: 'proposal-hook-skipped',
      hookId: 'flaky',
      hookVersion: 'test@1',
      reason: 'transient failure',
    })
  })

  it('keeps a bestEffort hook’s provenance even when it writes and then throws', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    let proposed: AppendSlotOperationResult | undefined
    const hook: ProposalHook = {
      id: 'writes-then-throws',
      version: 'test@1',
      bestEffort: true,
      async run(ctx) {
        proposed = await ctx.propose({
          op: 'state.add',
          slot: 'open-files',
          scope: 'conversation',
          initiator: 'model',
          key: 'a.ts',
          member: { kind: 'value', value: inlineText('a') },
        })
        throw new Error('boom after writing')
      },
    }

    const result = await take(store, conversation, causedBy, {
      slots: { declarations: [OPEN_FILES] },
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('completed')
    expect(proposed?.ok).toBe(true)

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.deviations).toContainEqual({
      kind: 'proposal-hook-skipped',
      hookId: 'writes-then-throws',
      hookVersion: 'test@1',
      reason: 'boom after writing',
    })
    // The write it made before throwing is not lost from provenance just
    // because the hook then threw — `context.state.appended` still needs to
    // be traceable back to the hook that produced it.
    expect(recipe.proposalHookVersions).toStrictEqual([
      {
        hookId: 'writes-then-throws',
        hookVersion: 'test@1',
        emittedEventIds: [proposed?.ok === true ? proposed.eventId : undefined],
      },
    ])
  })

  it('fails the step when a non-bestEffort hook throws, the same way a decide failure does', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const hook = throwingHook('strict', false, 'boom')

    const result = await take(store, conversation, causedBy, {
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') return
    expect(result.code).toBe('proposal-hook-failed')
    expect(result.message).toContain('boom')

    const events = await runEvents(store, result)
    expect(events.map((event) => event.type)).toContain('step.failed')
  })

  it('runs hooks in declared order, each seeing the effect of the one before it with no disk round trip', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    // `system` may both add and remove, unlike `OPEN_FILES` above, so a
    // permission denial can't be mistaken for the case this test is after.
    const SYSTEM_FILES: SlotDeclaration = {
      ...OPEN_FILES,
      name: 'system-files',
      addBy: ['system'],
      removeBy: ['system'],
    }
    let removed: AppendSlotOperationResult | undefined

    const adds: ProposalHook = {
      id: 'adds',
      version: 'test@1',
      async run(ctx) {
        await ctx.propose({
          op: 'state.add',
          slot: 'system-files',
          scope: 'conversation',
          initiator: 'system',
          key: 'a.ts',
          member: { kind: 'value', value: inlineText('a') },
        })
      },
    }
    const removes: ProposalHook = {
      id: 'removes',
      version: 'test@1',
      async run(ctx) {
        // `checkOperation` refuses a remove naming a key that isn't in the
        // folded state. Nothing was flushed to disk between the two hooks —
        // this only succeeds if `removes` sees `adds`'s write through the
        // emitter's in-memory local state.
        removed = await ctx.propose({
          op: 'state.remove',
          slot: 'system-files',
          scope: 'conversation',
          initiator: 'system',
          key: 'a.ts',
        })
      },
    }

    const result = await take(store, conversation, causedBy, {
      slots: { declarations: [SYSTEM_FILES] },
      hooks: proposalHookRegistry([adds, removes]),
    })
    expect(result.status).toBe('completed')
    expect(removed?.ok).toBe(true)

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(
      recipe.slots !== undefined && hasValue(recipe.slots) ? recipe.slots.value : undefined,
    ).toStrictEqual([{ slot: 'system-files', members: [] }])
  })

  it('a hook that compacts mid-turn, followed by a normal step whose context.assembled reflects the summary', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const userHead = conversation.head
    if (userHead === undefined) throw new Error('setup failed')

    const { handler } = echoTool()
    let outcome: CompactionOutcome | undefined
    const hook: ProposalHook = {
      id: 'compact-once',
      version: 'test@1',
      async run(ctx) {
        // Only the first step triggers it — a second call on the next step
        // would try to compact a range that no longer matches the path.
        if (ctx.stepIndex !== 0 || ctx.compact === undefined) return
        outcome = await ctx.compact({
          fromNodeId: userHead,
          toNodeId: userHead,
          instructions: 'summarize the above',
        })
      },
    }

    // The `compact` closure sends the child summarization turn through this
    // same adapter, so its request consumes the script's first entry before
    // the parent's own step 0 ever calls in: a plain answer for the child,
    // then the parent's usual two-step tool round trip.
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{}, { toolCalls: [CALL_ONE] }, {}]),
      tools: toolRegistry([handler]),
      hooks: proposalHookRegistry([hook]),
    })
    expect(result.status).toBe('completed')
    expect(outcome?.ok).toBe(true)
    if (outcome?.ok !== true) return

    const events = await runEvents(store, result)
    const assembledEvents = events.filter((event) => event.type === 'context.assembled')
    // One step to ask for the tool, one to answer — both after the hook ran.
    expect(assembledEvents).toHaveLength(2)
    const expectedSubstitution = {
      fromNodeId: userHead,
      toNodeId: userHead,
      summaryNodeId: outcome.summaryNodeId,
    }
    for (const event of assembledEvents) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const recipe = event.payload as ContextAssembledPayload
      expect(recipe.substitutions).toStrictEqual([expectedSubstitution])
    }

    // The summary is a real node, and the original message is still there.
    expect(conversation.tree.nodes.get(outcome.summaryNodeId)?.parentNodeId).toBe(userHead)
    expect(conversation.tree.nodes.has(userHead)).toBe(true)
  })

  it('the stage 5 done-bar: a retrieval hook queries something impure, pins it, and the model sees it — with no direct call to resolveTurnSlots or appendSlotOperation', async () => {
    const TICKET: SlotDeclaration = {
      name: 'ticket',
      shape: 'register',
      member: 'ref',
      resolver: 'ticket-index',
      scope: 'conversation',
      addBy: ['system'],
      removeBy: ['system'],
      onRemoved: 'silent',
    }

    const ticketIndex: Resolver = {
      id: 'ticket-index',
      version: 'test@1',
      async resolve() {
        return {
          kind: 'inline' as const,
          mediaType: 'text/plain',
          bytes: 'ticket whorl-42: fix the flaky test'.length,
          hash: 'sha256:ticket-whorl-42',
          tags: [],
          data: 'ticket whorl-42: fix the flaky test',
        }
      },
    }

    const retrievalHook: ProposalHook = {
      id: 'ticket-retrieval',
      version: 'test@1',
      async run(ctx) {
        if (ctx.stepIndex !== 0) return
        const found = await queryLiveIndex()
        await ctx.propose({
          op: 'state.set',
          slot: 'ticket',
          scope: 'conversation',
          initiator: 'system',
          member: { kind: 'ref', ref: found.ref, versionId: found.versionId },
        })
      },
    }

    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel()

    const result = await take(store, conversation, causedBy, {
      adapter,
      slots: { declarations: [TICKET], resolvers: resolverRegistry([ticketIndex]) },
      hooks: proposalHookRegistry([retrievalHook]),
    })
    expect(result.status).toBe('completed')

    // The very next `decide` call — this same step's, since the hook ran
    // before it — saw the pin and rendered it. No host code anywhere in this
    // test called `resolveTurnSlots` or `appendSlotOperation` directly.
    const body = new TextDecoder().decode(adapter.sent[0]?.body)
    expect(body).toContain('fix the flaky test')

    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload
    expect(recipe.resolverVersions).toContain('ticket-index@test@1')
    expect(recipe.proposalHookVersions?.[0]?.hookId).toBe('ticket-retrieval')
  })
})

describe('a full statement bigger than the blob cutoff', () => {
  /** Big enough to be over any cutoff a test sets, and stable so its hash is. */
  const LONG_PROMPT = 'be brief. '.repeat(200)

  async function assembledOf(
    store: StorageDriver,
    result: TurnResult,
  ): Promise<ContextAssembledPayload> {
    const events = await runEvents(store, result)
    const assembled = events.find((event) => event.type === 'context.assembled')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return assembled?.payload as ContextAssembledPayload
  }

  it('goes to the blob store, leaving the hash and a uri on the record', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      assembly: { budgetLimit: 100_000, systemPrompt: { text: LONG_PROMPT, version: 'sp@7' } },
      blobStatementsOver: 100,
    })

    const recipe = await assembledOf(store, result)
    // Still a full statement — a later step's pointer may name it — with the
    // field's own hash unchanged, so that check needs nothing fetched.
    expect(recipe.systemPrompt === undefined ? undefined : isStated(recipe.systemPrompt)).toBe(true)
    expect(recipe.systemPrompt === undefined ? undefined : hasValue(recipe.systemPrompt)).toBe(
      false,
    )
    expect(recipe.systemPrompt?.hash).toBe(systemPromptHash(LONG_PROMPT))
  })

  it('reads back through the blob as the text that was recorded', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      assembly: { budgetLimit: 100_000, systemPrompt: { text: LONG_PROMPT, version: 'sp@7' } },
      blobStatementsOver: 100,
    })

    const recipe = await assembledOf(store, result)
    const statement = recipe.systemPrompt
    if (statement === undefined || !isStated(statement)) throw new Error('expected a statement')
    expect(await readStatement(store, SCOPE, statement)).toBe(LONG_PROMPT)
  })

  it('leaves a statement under the cutoff in the event', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      assembly: { budgetLimit: 100_000, systemPrompt: { text: 'be brief', version: 'sp@7' } },
      blobStatementsOver: 100,
    })

    const recipe = await assembledOf(store, result)
    expect(recipe.systemPrompt).toStrictEqual({
      value: 'be brief',
      hash: systemPromptHash('be brief'),
    })
  })

  it('keeps the value in the event when no cutoff is set', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const result = await take(store, conversation, causedBy, {
      assembly: { budgetLimit: 100_000, systemPrompt: { text: LONG_PROMPT, version: 'sp@7' } },
    })

    const recipe = await assembledOf(store, result)
    expect(recipe.systemPrompt === undefined ? undefined : hasValue(recipe.systemPrompt)).toBe(true)
  })

  it('keeps the value in the event when the conversation went away underneath it', async () => {
    // A conversation destroyed since this run's last flush makes `putBlob`
    // refuse. The step must not grow a second way to report that: it carries on
    // and fails at the append, which is where the loop already knows how.
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const refusing: StorageDriver = {
      open: (stream, options) => store.open(stream, options),
      read: (stream, fromSeq, limit) => store.read(stream, fromSeq, limit),
      listStreams: (scope) => store.listStreams(scope),
      listConversations: (query) => store.listConversations(query),
      listTenants: () => store.listTenants(),
      loadCheckpoint: (reader, stream) => store.loadCheckpoint(reader, stream),
      saveCheckpoint: (reader, stream, seq) => store.saveCheckpoint(reader, stream, seq),
      listCheckpoints: (stream) => store.listCheckpoints(stream),
      readBlob: (scope, uri) => store.readBlob(scope, uri),
      destroyConversation: (scope, verified) => store.destroyConversation(scope, verified),
      close: () => Promise.resolve(),
      putBlob: () => Promise.reject(new StreamDestroyedError('acme:conv_1')),
    }
    const result = await take(refusing, conversation, causedBy, {
      assembly: { budgetLimit: 100_000, systemPrompt: { text: LONG_PROMPT, version: 'sp@7' } },
      blobStatementsOver: 100,
    })
    expect(result.status).toBe('completed')

    const recipe = await assembledOf(store, result)
    expect(recipe.systemPrompt === undefined ? undefined : hasValue(recipe.systemPrompt)).toBe(true)
  })

  it('is what a later step points back at, so the blob is written once', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const { handler } = echoTool()
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([
        { deltas: [{ kind: 'output', text: 'let me check' }], toolCalls: [CALL_ONE] },
        { deltas: [{ kind: 'output', text: 'it said hi' }] },
      ]),
      assembly: { budgetLimit: 100_000, systemPrompt: { text: LONG_PROMPT, version: 'sp@7' } },
      blobStatementsOver: 100,
      tools: toolRegistry([handler]),
    })

    const events = await runEvents(store, result)
    const steps = events.filter((event) => event.type === 'context.assembled')
    expect(steps.length).toBe(2)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const second = steps[1]?.payload as ContextAssembledPayload
    // A blob-backed statement is a full statement, so `advance` recorded it as
    // the prior and step two points back rather than writing the blob again.
    expect(second.systemPrompt === undefined ? undefined : isStated(second.systemPrompt)).toBe(
      false,
    )
    expect(second.systemPrompt).toStrictEqual({
      hash: systemPromptHash(LONG_PROMPT),
      seq: steps[0]?.seq,
    })
  })
})

describe('restating a slot across steps', () => {
  const OPEN_FILES: SlotDeclaration = {
    name: 'open-files',
    shape: 'set',
    member: 'value',
    scope: 'conversation',
    addBy: ['model', 'user'],
    removeBy: ['user'],
    onRemoved: 'tombstone',
  }

  it('points the second step back at the first, instead of stating them again', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      {
        op: 'state.add',
        slot: 'open-files',
        scope: 'conversation',
        initiator: 'user',
        key: 'a.ts',
        member: { kind: 'value', value: inlineText('contents of a') },
      },
      USER,
      resolverRegistry([]),
    )

    const { handler } = echoTool()
    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([
        { deltas: [{ kind: 'output', text: 'let me check' }], toolCalls: [CALL_ONE] },
        { deltas: [{ kind: 'output', text: 'it said hi' }] },
      ]),
      slots: { declarations: [OPEN_FILES] },
      tools: toolRegistry([handler]),
    })
    expect(result.status).toBe('completed')

    const steps = (await runEvents(store, result)).filter(
      (event) => event.type === 'context.assembled',
    )
    expect(steps.length).toBe(2)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const first = steps[0]?.payload as ContextAssembledPayload
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const second = steps[1]?.payload as ContextAssembledPayload

    expect(first.slots !== undefined && hasValue(first.slots)).toBe(true)
    expect(second.slots).toStrictEqual({ hash: first.slots?.hash, seq: steps[0]?.seq })
  })
})
