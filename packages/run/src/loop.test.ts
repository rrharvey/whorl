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
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText, renderedHash } from './content.js'
import type {
  ContextAssembledPayload,
  ModelResponseFailedPayload,
  TransientRunEvent,
} from './events.js'
import { fakeModel, type FakeModel } from './fake-model.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer, SamplingParams } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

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
          text: block.parts.map((part) => part.text).join(''),
        })),
        sampling: input.sampling,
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
  const conversation = await openConversation(store, SCOPE, { now: () => 1_770_000_000_000 })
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
    if (!result.ok) throw new Error(result.message)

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
    expect(result.ok && result.seq).toBe(2)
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
    const conversation = await openConversation(store, SCOPE)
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
