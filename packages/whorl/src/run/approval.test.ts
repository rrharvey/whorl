/**
 * Approval before a call runs.
 *
 * A tool that sets `needsApproval` pauses the run before the call starts.
 * `resumeTurn` with a `decision` either runs the call or tells the model it
 * was declined.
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
  type RunId,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import {
  toolRegistry,
  type ApprovalRule,
  type EffectfulTool,
  type ToolDeclaration,
  type ToolHandler,
} from '../tools/index.js'
import { tool } from '../agent/tool.js'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { findExpiredSuspensions } from './expire.js'
import { fakeModel } from './fake-model.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import { resumeTurn } from './resume-turn.js'
import type { ProviderRequest, RenderInput, Renderer } from './render.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_approval'),
}

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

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

const DELETE_CALL = {
  toolCallId: toolCallId('call_delete'),
  name: 'delete_note',
  arguments: inlineText('{"title":"groceries"}', ['tool-io'], 'application/json'),
}

const DELETE_NOTE: EffectfulTool = {
  name: 'delete_note',
  description: 'Deletes a note by its title.',
  inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
  schemaVersion: '1',
  effectful: true,
  honorsIdempotencyKey: true,
}

/** A delete tool that counts its runs, with the approval rule a test gives it. */
function deleteNote(needsApproval: ApprovalRule | undefined): {
  handler: ToolHandler
  runs: unknown[]
} {
  const runs: unknown[] = []
  return {
    runs,
    handler: {
      declaration: DELETE_NOTE,
      run(args) {
        runs.push(args)
        return { content: 'deleted' }
      },
      ...(needsApproval === undefined ? {} : { needsApproval }),
    },
  }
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

async function asked(store: StorageDriver): Promise<ConversationWriter> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => NOW,
  })
  const sent = await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [inlineText('delete my groceries note')],
  })
  if (!sent.ok) throw new Error('setup failed')
  return conversation
}

function request(
  store: StorageDriver,
  conversation: ConversationWriter,
  handler: ToolHandler,
  now: () => number = () => NOW,
): TurnRequest {
  return {
    driver: store,
    conversation,
    context: { ...USER, initiator: 'system' },
    renderer: jsonRenderer,
    adapter: fakeModel([{ toolCalls: [DELETE_CALL] }, {}]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    tools: toolRegistry([handler]),
    now,
  }
}

async function runEvents(store: StorageDriver, runId: RunId): Promise<readonly DurableEvent[]> {
  return readStream(store, { scope: 'run', ...SCOPE, runId })
}

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

describe('a call that needs approval', () => {
  it('pauses the run before the call starts', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(true)

    const result = await runTurn(request(store, conversation, handler))

    expect(result).toMatchObject({
      status: 'suspended',
      toolCallId: DELETE_CALL.toolCallId,
      waitingFor: 'approval',
    })
    expect(runs).toHaveLength(0)
    const events = await runEvents(store, result.runId)
    expect(types(events)).not.toContain('tool.call.started')
    expect(events.at(-1)).toMatchObject({
      type: 'run.paused',
      toolCallId: DELETE_CALL.toolCallId,
      payload: { waitingFor: 'approval' },
    })
    const state = reconcile(result.runId, events)
    expect(state.pausedFor).toBe('approval')
    expect(state.pausedToolCallId).toBe(DELETE_CALL.toolCallId)
    expect(state.dangling).toHaveLength(0)
  })

  it('runs the call on a yes and carries the run on', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(true)
    const paused = await runTurn(request(store, conversation, handler))

    const result = await resumeTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel({}),
      context: USER,
      runId: paused.runId,
      toolCallId: DELETE_CALL.toolCallId,
      decision: { approved: true },
    })

    expect(result.status).toBe('completed')
    expect(runs).toStrictEqual([{ title: 'groceries' }])
    const events = await runEvents(store, paused.runId)
    const after = types(events).slice(types(events).indexOf('run.paused') + 1)
    expect(after.slice(0, 3)).toStrictEqual([
      'tool.call.authorized',
      'tool.call.started',
      'tool.call.completed',
    ])
    const authorized = events.find((event) => event.type === 'tool.call.authorized')
    expect(authorized?.payload).toStrictEqual({ decidedBy: 'human' })
    expect(authorized?.principal).toBe(USER.principal)
    const toolNode = [...conversation.tree.nodes.values()].find((node) => node.role === 'tool')
    expect(toolNode?.parts[0]).toMatchObject({ data: 'deleted' })
  })

  it('tells the model the call was declined on a no, with the reason', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(true)
    const paused = await runTurn(request(store, conversation, handler))

    const result = await resumeTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel({}),
      context: USER,
      runId: paused.runId,
      toolCallId: DELETE_CALL.toolCallId,
      decision: { approved: false, reason: 'I still need that list' },
    })

    expect(result.status).toBe('completed')
    expect(runs).toHaveLength(0)
    const events = await runEvents(store, paused.runId)
    expect(types(events)).not.toContain('tool.call.started')
    const denied = events.find((event) => event.type === 'tool.call.denied')
    expect(denied?.payload).toMatchObject({ code: 'declined' })
    expect(JSON.stringify(denied?.payload)).toContain('I still need that list')
    const toolNode = [...conversation.tree.nodes.values()].find((node) => node.role === 'tool')
    expect(toolNode?.isError).toBe(true)
    expect(JSON.stringify(toolNode?.parts)).toContain('I still need that list')
  })

  it('refuses a result for a call that waits for a decision, and the reverse', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler } = deleteNote(true)
    const paused = await runTurn(request(store, conversation, handler))

    const wrong = await resumeTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel({}),
      context: USER,
      runId: paused.runId,
      toolCallId: DELETE_CALL.toolCallId,
      result: { content: 'deleted' },
    })
    expect(wrong).toMatchObject({ status: 'failed', code: 'wrong-answer' })

    const both = await resumeTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel({}),
      context: USER,
      runId: paused.runId,
      toolCallId: DELETE_CALL.toolCallId,
      result: { content: 'deleted' },
      decision: { approved: true },
    })
    expect(both).toMatchObject({ status: 'failed', code: 'bad-answer' })
    // Neither refusal touched the run, so it still waits.
    expect(reconcile(paused.runId, await runEvents(store, paused.runId)).pausedFor).toBe('approval')
  })

  it('asks only when the rule says so, and records a pass as policy', async () => {
    const store = driver()
    const conversation = await asked(store)
    const seen: unknown[] = []
    const { handler, runs } = deleteNote((args) => {
      seen.push(args)
      return args['title'] === 'taxes'
    })

    const result = await runTurn(request(store, conversation, handler))

    expect(result.status).toBe('completed')
    expect(seen).toStrictEqual([{ title: 'groceries' }])
    expect(runs).toHaveLength(1)
    const events = await runEvents(store, result.runId)
    const authorized = events.find((event) => event.type === 'tool.call.authorized')
    expect(authorized?.payload).toStrictEqual({ decidedBy: 'policy' })
    expect(types(events)).not.toContain('run.paused')
  })

  it('fails the call when the rule throws, without running it', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(() => {
      throw new Error('no policy service')
    })

    const result = await runTurn(request(store, conversation, handler))

    expect(result.status).toBe('completed')
    expect(runs).toHaveLength(0)
    const events = await runEvents(store, result.runId)
    const failed = events.find((event) => event.type === 'tool.call.failed')
    expect(failed?.payload).toMatchObject({ code: 'approval-check-failed' })
  })

  it('expires a wait measured from when the run paused', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler } = deleteNote(true)
    const paused = await runTurn(request(store, conversation, handler))

    const waits = await findExpiredSuspensions({
      driver: store,
      scope: SCOPE,
      tools: [{ ...DELETE_NOTE, suspensionTimeoutMs: 1_000 }],
      now: () => NOW + 5_000,
    })

    expect(waits).toMatchObject([
      {
        runId: paused.runId,
        toolCallId: DELETE_CALL.toolCallId,
        name: 'delete_note',
        waitedMs: 5_000,
        timeoutMs: 1_000,
      },
    ])
  })

  it('takes a rule from tool(), with the arguments its schema checked', async () => {
    const store = driver()
    const conversation = await asked(store)
    const titles: string[] = []
    const handler = tool({
      name: 'delete_note',
      description: 'Deletes a note by its title.',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      effectful: true,
      honorsIdempotencyKey: true,
      needsApproval: (args) => {
        titles.push(String(args['title']))
        return true
      },
      run: () => 'deleted',
    })

    const result = await runTurn(request(store, conversation, handler))

    expect(result).toMatchObject({ status: 'suspended', waitingFor: 'approval' })
    expect(titles).toStrictEqual(['groceries'])
  })

  it('leaves needsApproval off a tool() that does not ask', () => {
    const handler = tool({
      name: 'clock',
      description: 'Tells the time.',
      inputSchema: { type: 'object' },
      needsApproval: false,
      run: () => 'noon',
    })
    expect('needsApproval' in handler).toBe(false)
  })

  it('runs the calls after the paused one once it is decided, pausing again on the next', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(true)
    const second = {
      ...DELETE_CALL,
      toolCallId: toolCallId('call_delete_2'),
      arguments: inlineText('{"title":"taxes"}', ['tool-io'], 'application/json'),
    }
    const paused = await runTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel([{ toolCalls: [DELETE_CALL, second] }, {}]),
    })
    expect(paused).toMatchObject({ status: 'suspended', toolCallId: DELETE_CALL.toolCallId })

    const next = await resumeTurn({
      ...request(store, conversation, handler),
      adapter: fakeModel({}),
      context: USER,
      runId: paused.runId,
      toolCallId: DELETE_CALL.toolCallId,
      decision: { approved: true },
    })
    // The second call asks too, so the run pauses again in the same step.
    expect(next).toMatchObject({
      status: 'suspended',
      toolCallId: second.toolCallId,
      waitingFor: 'approval',
    })
    expect(runs).toStrictEqual([{ title: 'groceries' }])

    const adapter = fakeModel({})
    const done = await resumeTurn({
      ...request(store, conversation, handler),
      adapter,
      context: USER,
      runId: paused.runId,
      toolCallId: second.toolCallId,
      decision: { approved: false },
    })
    expect(done.status).toBe('completed')
    expect(runs).toStrictEqual([{ title: 'groceries' }])
    // One model step after the pauses, and it read both results.
    expect(adapter.sent).toHaveLength(1)
    const tools = [...conversation.tree.nodes.values()].filter((node) => node.role === 'tool')
    expect(tools.map((node) => [node.toolCallId, node.isError ?? false])).toStrictEqual([
      [DELETE_CALL.toolCallId, false],
      [second.toolCallId, true],
    ])
  })

  it('runs the calls after a client-side tool once the client answers', async () => {
    const store = driver()
    const conversation = await asked(store)
    const { handler, runs } = deleteNote(undefined)
    const confirm = {
      toolCallId: toolCallId('call_confirm'),
      name: 'confirm',
      arguments: inlineText('{}', ['tool-io'], 'application/json'),
    }
    const confirmTool: ToolDeclaration = {
      name: 'confirm',
      description: 'Asks the user to confirm.',
      inputSchema: { type: 'object' },
      schemaVersion: '1',
      effectful: false,
      clientSide: true,
    }
    const base = request(store, conversation, handler)
    const paused = await runTurn({
      ...base,
      adapter: fakeModel([{ toolCalls: [confirm, DELETE_CALL] }, {}]),
      assembly: { budgetLimit: 100_000, tools: [confirmTool, DELETE_NOTE] },
    })
    expect(paused).toMatchObject({ status: 'suspended', waitingFor: 'result' })
    expect(runs).toHaveLength(0)

    const done = await resumeTurn({
      ...base,
      adapter: fakeModel({}),
      assembly: { budgetLimit: 100_000, tools: [confirmTool, DELETE_NOTE] },
      context: USER,
      runId: paused.runId,
      toolCallId: confirm.toolCallId,
      result: { content: 'yes' },
    })

    expect(done.status).toBe('completed')
    expect(runs).toStrictEqual([{ title: 'groceries' }])
  })
})
