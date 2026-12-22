/**
 * A tool that writes slots through its result: the writes land after the
 * result, as the model, and the next step's request shows them.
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
import type { SlotDeclaration } from '../slots/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import {
  toolRegistry,
  type ToolArguments,
  type ToolHandler,
  type ToolResult,
  type ToolSlotWrite,
} from '../tools/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  hasValue,
  type ContextAssembledPayload,
  type ContextStateAppendedPayload,
  type ContextStateDeniedPayload,
} from './events.js'
import { fakeModel } from './fake-model.js'
import type { Fulfilment, ToolFulfiller } from './fulfil.js'
import { runTurn, type TurnRequest, type TurnResult } from './loop.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'
import { resolverRegistry, type Resolver } from './resolver.js'
import { resumeTurn } from './resume-turn.js'
import { foldConversationSlotState } from './state-reader.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_notes'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}

/** Sends each block's text as JSON, so a test can look for a slot's text in the request. */
const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify(
        input.blocks.map((block) =>
          block.parts.map((part) => ('text' in part ? part.text : part.kind)).join(''),
        ),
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

/** The note a notes app has open. The model may set it and clear it. */
const OPEN_NOTE: SlotDeclaration = {
  name: 'open-note',
  shape: 'register',
  member: 'value',
  scope: 'conversation',
  addBy: ['model'],
  removeBy: ['model'],
  onRemoved: 'silent',
}

/** Notes pinned for this run only. */
const PINNED: SlotDeclaration = {
  name: 'pinned',
  shape: 'set',
  member: 'value',
  scope: 'run',
  addBy: ['model'],
  removeBy: ['model'],
  onRemoved: 'silent',
}

/** A note the model links by reference. The `notes` resolver reads it. */
const LINKED_NOTE: SlotDeclaration = {
  name: 'linked-note',
  shape: 'register',
  member: 'ref',
  resolver: 'notes',
  scope: 'conversation',
  addBy: ['model'],
  removeBy: ['model'],
  onRemoved: 'silent',
}

const NOTES: Resolver = {
  id: 'notes',
  version: '1',
  resolve: async (ref, versionId) => {
    if (ref !== 'groceries') throw new Error(`no note "${ref}"`)
    return inlineText(`eggs, flour (${versionId})`)
  },
}

/** Settings only the host writes. */
const SETTINGS: SlotDeclaration = {
  name: 'settings',
  shape: 'register',
  member: 'value',
  scope: 'conversation',
  addBy: ['system'],
  removeBy: ['system'],
  onRemoved: 'silent',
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

async function asked(
  store: StorageDriver,
): Promise<{ conversation: ConversationWriter; causedBy: EventId }> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    now: () => 1_770_000_000_000,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('open my shopping note')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return { conversation, causedBy: sent.eventId }
}

/** A notes tool whose result carries the writes its arguments name. */
function notesTool(
  writes: (args: ToolArguments) => readonly ToolSlotWrite[],
  extra: Partial<ToolResult> = {},
): ToolHandler {
  return {
    declaration: {
      name: 'notes',
      description: 'Opens and pins notes',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: false,
    },
    run: (args) => ({ content: 'done', ...extra, slots: writes(args) }),
  }
}

function call(id: string, args: object = {}): ToolCall {
  return {
    toolCallId: toolCallId(id),
    name: 'notes',
    arguments: inlineText(JSON.stringify(args), ['tool-io'], 'application/json'),
  }
}

const value = (text: string) => ({ kind: 'value' as const, value: inlineText(text) })

async function take(
  store: StorageDriver,
  conversation: ConversationWriter,
  causedBy: EventId,
  over: Partial<TurnRequest>,
): Promise<TurnResult> {
  return runTurn({
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system', causedBy },
    renderer: jsonRenderer,
    adapter: fakeModel(),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => 1_770_000_000_000,
    ...over,
  })
}

async function runEvents(store: StorageDriver, result: TurnResult) {
  return readStream(store, { scope: 'run', ...SCOPE, runId: result.runId })
}

const ofType = (events: readonly DurableEvent[], type: string) =>
  events.filter((event) => event.type === type)

function assembledSlots(events: readonly DurableEvent[], step: number) {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const recipe = ofType(events, 'context.assembled')[step]?.payload as
    | ContextAssembledPayload
    | undefined
  const stated =
    recipe?.slots !== undefined && hasValue(recipe.slots) ? recipe.slots.value : undefined
  // A slot with nothing in it says nothing about what a tool wrote.
  const filled = stated?.filter((slot) => slot.members.length > 0) ?? []
  return filled.length === 0 ? undefined : filled
}

describe('a tool that writes slots', () => {
  it('sets a conversation slot the next step shows, written as the model and caused by the call', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [call('call_1')] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([
        notesTool(() => [{ op: 'state.set', slot: 'open-note', member: value('eggs, milk') }]),
      ]),
      slots: { declarations: [OPEN_NOTE] },
    })
    expect(result.status).toBe('completed')

    const events = await runEvents(store, result)
    expect(assembledSlots(events, 0)).toBeUndefined()
    expect(assembledSlots(events, 1)).toStrictEqual([
      { slot: 'open-note', members: [{ member: value('eggs, milk') }] },
    ])
    expect(new TextDecoder().decode(adapter.sent[1]?.body)).toContain('eggs, milk')
    expect(new TextDecoder().decode(adapter.sent[0]?.body)).not.toContain('eggs, milk')

    const completed = ofType(events, 'tool.call.completed')[0]
    expect(completed?.payload).toMatchObject({
      slots: [{ op: 'state.set', slot: 'open-note', member: value('eggs, milk') }],
    })

    const appended = ofType(await readStream(store, conversation.stream), 'context.state.appended')
    expect(appended).toHaveLength(1)
    expect(appended[0]?.initiator).toBe('model')
    expect(appended[0]?.causedBy).toBe(completed?.id)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = appended[0]?.payload as ContextStateAppendedPayload
    expect(payload.initiator).toBe('model')

    // Anchored at the tool node: from the assistant node before it, the slot is empty.
    const tree = await foldStream(store, conversation.stream)
    const nodes = [...tree.nodes.values()]
    const toolNode = nodes.find((node) => node.role === 'tool')
    expect(payload.anchor).toBe(toolNode?.nodeId)
    const assistant = nodes.find((node) => node.role === 'assistant')
    const before = foldConversationSlotState(
      tree,
      assistant?.nodeId,
      OPEN_NOTE,
      await readStream(store, conversation.stream),
    )
    expect(before).toStrictEqual({ shape: 'register', value: undefined })
  })

  it('adds to a run slot the next step of the same run sees and a second run does not', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const tools = toolRegistry([
      notesTool(() => [{ op: 'state.add', slot: 'pinned', key: 'n1', member: value('bread') }]),
    ])

    const first = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [call('call_1')] }, {}]),
      tools,
      slots: { declarations: [PINNED] },
    })
    expect(first.status).toBe('completed')
    const events = await runEvents(store, first)
    expect(assembledSlots(events, 1)).toStrictEqual([
      { slot: 'pinned', members: [{ key: 'n1', member: value('bread') }] },
    ])
    const appended = ofType(events, 'context.state.appended')[0]
    expect(appended?.toolCallId).toBe('call_1')
    expect(appended?.stepId).toBe(ofType(events, 'step.started')[0]?.stepId)
    expect(appended?.initiator).toBe('model')

    const second = await take(store, conversation, causedBy, {
      adapter: fakeModel([{}]),
      tools,
      slots: { declarations: [PINNED] },
    })
    expect(assembledSlots(await runEvents(store, second), 0)).toBeUndefined()
  })

  it('records a write the slot does not allow from the model as refused, and still hands the result over', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [call('call_1')] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([
        notesTool(() => [{ op: 'state.set', slot: 'settings', member: value('dark mode') }]),
      ]),
      slots: { declarations: [SETTINGS] },
    })
    expect(result.status).toBe('completed')

    const denied = ofType(await readStream(store, conversation.stream), 'context.state.denied')
    expect(denied).toHaveLength(1)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const refused = denied[0]?.payload as ContextStateDeniedPayload | undefined
    expect(refused?.reason).toMatch(/model/)
    const events = await runEvents(store, result)
    expect(assembledSlots(events, 1)).toBeUndefined()
    expect(adapter.sent).toHaveLength(2)
    const tree = await foldStream(store, conversation.stream)
    const toolNode = [...tree.nodes.values()].find((node) => node.role === 'tool')
    expect(toolNode?.parts[0]).toMatchObject({ data: 'done' })
  })

  it('records a write to an undeclared slot as refused, and applies the writes after it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)

    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [call('call_1')] }, {}]),
      tools: toolRegistry([
        notesTool(() => [
          { op: 'state.set', slot: 'no-such-slot', member: value('lost') },
          { op: 'state.set', slot: 'open-note', member: value('kept') },
        ]),
      ]),
      slots: { declarations: [OPEN_NOTE] },
    })
    expect(result.status).toBe('completed')

    const events = await runEvents(store, result)
    expect(ofType(events, 'tool.call.completed')).toHaveLength(1)
    const denied = ofType(events, 'context.state.denied')
    expect(denied).toHaveLength(1)
    expect(denied[0]?.toolCallId).toBe('call_1')
    expect(denied[0]?.payload).toMatchObject({
      slot: 'no-such-slot',
      scope: 'run',
      reason: 'no slot named "no-such-slot" is declared',
    })
    expect(assembledSlots(events, 1)).toStrictEqual([
      { slot: 'open-note', members: [{ member: value('kept') }] },
    ])
  })

  it('applies several writes in order, and a later call in the step sees an earlier one', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const tools = toolRegistry([
      notesTool((args) =>
        args['step'] === 'first'
          ? [
              { op: 'state.add', slot: 'pinned', key: 'n1', member: value('bread') },
              { op: 'state.add', slot: 'pinned', key: 'n2', member: value('jam') },
            ]
          : // Removing n1 is only allowed if the first call's add is visible.
            [{ op: 'state.remove', slot: 'pinned', key: 'n1' }],
      ),
    ])

    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([
        { toolCalls: [call('call_1', { step: 'first' }), call('call_2', { step: 'second' })] },
        {},
      ]),
      tools,
      slots: { declarations: [PINNED] },
    })
    expect(result.status).toBe('completed')

    const events = await runEvents(store, result)
    expect(ofType(events, 'context.state.denied')).toHaveLength(0)
    expect(assembledSlots(events, 1)).toStrictEqual([
      { slot: 'pinned', members: [{ key: 'n2', member: value('jam') }] },
    ])
  })

  it('writes on a call that ends the turn, and the next turn sees it', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)

    const first = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [call('call_1')] }]),
      tools: toolRegistry([
        notesTool(() => [{ op: 'state.set', slot: 'open-note', member: value('eggs') }], {
          endTurn: { text: 'Opened your note.' },
        }),
      ]),
      slots: { declarations: [OPEN_NOTE] },
    })
    expect(first.status).toBe('completed')

    const again = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: conversation.head,
      role: 'user',
      parts: [inlineText('what is on it?')],
    })
    if (!again.ok) throw new Error('setup failed')
    const adapter = fakeModel([{}])
    await take(store, conversation, again.eventId, {
      adapter,
      slots: { declarations: [OPEN_NOTE] },
    })
    expect(new TextDecoder().decode(adapter.sent[0]?.body)).toContain('eggs')
  })

  it('pins a ref member through the slot’s resolver, and the next step shows its text', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [call('call_1')] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([
        notesTool(() => [
          {
            op: 'state.set',
            slot: 'linked-note',
            member: { kind: 'ref', ref: 'groceries', versionId: 'v2' },
          },
        ]),
      ]),
      slots: { declarations: [LINKED_NOTE], resolvers: resolverRegistry([NOTES]) },
    })
    expect(result.status).toBe('completed')

    expect(new TextDecoder().decode(adapter.sent[1]?.body)).toContain('eggs, flour (v2)')
    const appended = ofType(await readStream(store, conversation.stream), 'context.state.appended')
    expect(appended[0]?.payload).toMatchObject({
      op: 'state.set',
      member: {
        kind: 'ref',
        ref: 'groceries',
        versionId: 'v2',
        contentHash: inlineText('eggs, flour (v2)').hash,
      },
    })
  })

  it('records a ref member whose resolver fails as refused, and the run goes on', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const adapter = fakeModel([{ toolCalls: [call('call_1')] }, {}])

    const result = await take(store, conversation, causedBy, {
      adapter,
      tools: toolRegistry([
        notesTool(() => [
          {
            op: 'state.set',
            slot: 'linked-note',
            member: { kind: 'ref', ref: 'missing', versionId: 'v1' },
          },
          { op: 'state.set', slot: 'open-note', member: value('kept') },
        ]),
      ]),
      slots: {
        declarations: [LINKED_NOTE, OPEN_NOTE],
        resolvers: resolverRegistry([NOTES]),
      },
    })
    expect(result.status).toBe('completed')
    expect(adapter.sent).toHaveLength(2)

    const conversationEvents = await readStream(store, conversation.stream)
    const denied = ofType(conversationEvents, 'context.state.denied')
    expect(denied).toHaveLength(1)
    expect(denied[0]?.payload).toMatchObject({
      slot: 'linked-note',
      scope: 'conversation',
      reason: 'the member could not be read: no note "missing"',
    })
    expect(ofType(conversationEvents, 'context.state.appended')).toHaveLength(1)
  })

  it('applies the writes a replayed result carries', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const fulfiller: ToolFulfiller = {
      fulfil: (): Fulfilment => ({
        kind: 'result',
        result: {
          content: 'done',
          slots: [{ op: 'state.set', slot: 'open-note', member: value('recorded') }],
        },
      }),
    }

    const result = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [call('call_1')] }, {}]),
      tools: toolRegistry([notesTool(() => [])]),
      slots: { declarations: [OPEN_NOTE] },
      fulfiller,
    })
    expect(assembledSlots(await runEvents(store, result), 1)).toStrictEqual([
      { slot: 'open-note', members: [{ member: value('recorded') }] },
    ])
  })

  it('refuses a client-side result that carries slot writes', async () => {
    const store = driver()
    const { conversation, causedBy } = await asked(store)
    const suspended = await take(store, conversation, causedBy, {
      adapter: fakeModel([{ toolCalls: [call('call_1')] }, {}]),
      assembly: {
        budgetLimit: 100_000,
        tools: [
          {
            name: 'notes',
            description: 'Opens notes on the device',
            inputSchema: { type: 'object' },
            schemaVersion: '1',
            effectful: false,
            clientSide: true,
          },
        ],
      },
      slots: { declarations: [OPEN_NOTE] },
    })
    expect(suspended.status).toBe('suspended')

    const resumed = await resumeTurn({
      driver: store,
      conversation,
      context: { ...USER, initiator: 'user' },
      renderer: jsonRenderer,
      adapter: fakeModel([{}]),
      model: 'fake-1',
      modelSettings: { maxOutputTokens: 64 },
      assembly: { budgetLimit: 100_000 },
      runId: suspended.runId,
      toolCallId: toolCallId('call_1'),
      // A plain JavaScript client can hand this over even though the type forbids it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      result: {
        content: 'opened',
        slots: [{ op: 'state.set', slot: 'open-note', member: value('from the client') }],
      } as ToolResult,
    })
    expect(resumed).toMatchObject({ status: 'failed', code: 'client-slot-writes' })
  })
})
