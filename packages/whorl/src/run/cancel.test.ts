/**
 * Stopping a run that is paused on a tool call: what lands on the run, what
 * lands on the conversation, and what the next turn can do afterwards.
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
import { StaleEpochError, type ConversationScope, type StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { toolRegistry, type ToolDeclaration, type ToolHandler } from '../tools/index.js'
import { describe, expect, it } from 'vitest'
import { cancelPausedRun } from './cancel.js'
import { inlineText } from './content.js'
import { UNANSWERED_TOOL_RESULT } from './default.js'
import { findExpiredSuspensions } from './expire.js'
import { runTurn, type TurnRequest } from './loop.js'
import { readStream } from './read.js'
import { resumeTurn } from './resume-turn.js'
import { reconcile } from './resume.js'
import { scriptedModel, type ScriptedRequest, type ScriptStep } from './testing.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_cancel'),
}
const NOW = 1_770_000_000_000
const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_ada'),
}
const STOPPER: CommandContext = { ...USER, principal: principalId('usr_sam') }

const ASK_LOCATION: ToolDeclaration = {
  name: 'ask_location',
  description: 'Asks the browser where the user is.',
  inputSchema: { type: 'object' },
  schemaVersion: '1',
  effectful: false,
  clientSide: true,
}

const deleted: unknown[] = []
const DELETE_NOTE: ToolHandler = {
  declaration: {
    name: 'delete_note',
    description: 'Deletes a note.',
    inputSchema: { type: 'object' },
    schemaVersion: '1',
    effectful: true,
    honorsIdempotencyKey: true,
  },
  needsApproval: true,
  run(args) {
    deleted.push(args)
    return { content: 'deleted' }
  },
}

/** A call the scripted model asks for. Its id counts from `call_0_0`. */
function asks(name: string) {
  return { name, arguments: { title: 'groceries' } }
}

interface Rig {
  readonly driver: StorageDriver
  readonly conversation: ConversationWriter
  readonly request: (steps: readonly ScriptStep[], now?: number) => TurnRequest
  readonly say: (text: string) => Promise<void>
  readonly events: (runId: RunId) => Promise<readonly DurableEvent[]>
}

async function rig(): Promise<Rig> {
  const driver = new MemoryDriver()
  const conversation = await openConversation(driver, SCOPE, {
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    now: () => NOW,
  })
  deleted.length = 0
  return {
    driver,
    conversation,
    request(steps, now = NOW) {
      const model = scriptedModel(steps)
      return {
        driver,
        conversation,
        context: { ...USER, initiator: 'system' },
        renderer: model.renderer,
        adapter: model.adapter,
        model: 'scripted-1',
        modelSettings: { maxOutputTokens: 64 },
        assembly: {
          budgetLimit: 100_000,
          tools: [DELETE_NOTE.declaration, ASK_LOCATION],
        },
        tools: toolRegistry([DELETE_NOTE]),
        now: () => now,
      }
    },
    async say(text) {
      const sent = await conversation.appendMessage({
        ...USER,
        expectedHeadNodeId: conversation.head,
        role: 'user',
        parts: [inlineText(text, ['user-content'])],
      })
      if (!sent.ok) throw new Error('the message was refused')
    },
    events: (runId) => readStream(driver, { scope: 'run', ...SCOPE, runId }),
  }
}

const types = (events: readonly DurableEvent[]): string[] => events.map((event) => event.type)

describe('cancelPausedRun', () => {
  it('ends a run that waits for an approval, and the call never runs', async () => {
    const { driver, conversation, request, say, events } = await rig()
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    expect(paused.status).toBe('suspended')

    const stopped = await cancelPausedRun({
      driver,
      conversation,
      runId: paused.runId,
      context: STOPPER,
    })

    expect(stopped).toBe(true)
    expect(deleted).toHaveLength(0)
    const log = await events(paused.runId)
    expect(types(log).slice(types(log).indexOf('run.paused') + 1)).toStrictEqual([
      'tool.call.denied',
      'step.failed',
      'run.failed',
    ])
    expect(log.find((event) => event.type === 'tool.call.denied')).toMatchObject({
      toolCallId: 'call_0_0',
      principal: STOPPER.principal,
      payload: { code: 'cancelled' },
    })
    expect(log.at(-1)?.payload).toMatchObject({ code: 'cancelled' })
    expect(reconcile(paused.runId, log)).toMatchObject({
      finished: true,
      dangling: [],
      pausedToolCallId: undefined,
    })
    const node = [...conversation.tree.nodes.values()].at(-1)
    expect(node?.nodeId).toBe(conversation.head)
    expect(node).toMatchObject({ role: 'tool', toolCallId: 'call_0_0', isError: true })
    expect(JSON.stringify(node?.parts)).toContain('stopped before anyone approved delete_note')
  })

  it('ends a run that waits for a client-side tool, and records how long it waited', async () => {
    const { driver, conversation, request, say, events } = await rig()
    await say('what is the weather here')
    const paused = await runTurn(request([{ calls: [asks('ask_location')] }]))

    const stopped = await cancelPausedRun({
      driver,
      conversation,
      runId: paused.runId,
      context: STOPPER,
      now: () => NOW + 2_500,
    })

    expect(stopped).toBe(true)
    const log = await events(paused.runId)
    expect(log.find((event) => event.type === 'tool.call.failed')?.payload).toMatchObject({
      name: 'ask_location',
      code: 'cancelled',
      durationMs: 2_500,
    })
    expect(reconcile(paused.runId, log)).toMatchObject({ finished: true, dangling: [] })
  })

  it('tells a client that only watches the conversation that the run finished', async () => {
    const { driver, conversation, request, say } = await rig()
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    await cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER })

    const markers = (await readStream(driver, conversation.stream)).filter(
      (event) => event.type === 'run.status.changed',
    )
    expect(markers.at(-1)?.payload).toStrictEqual({ runId: paused.runId, status: 'finished' })
  })

  it('leaves a conversation that takes the next message, with later calls still unanswered', async () => {
    const { driver, conversation, request, say } = await rig()
    await say('delete both notes')
    // The run pauses on the first call, so the second never got a result.
    const paused = await runTurn(request([{ calls: [asks('delete_note'), asks('delete_note')] }]))
    await cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER })

    await say('never mind, just say hello')
    let read: ScriptedRequest | undefined
    const next = await runTurn(
      request([
        (seen) => {
          read = seen
          return { text: 'hello' }
        },
      ]),
    )
    expect(next.status).toBe('completed')
    // The model reads why the first call has no real result, and that the
    // second was never answered.
    const results = read?.messages.map((message) => message.text) ?? []
    expect(results.some((text) => text.includes('stopped before anyone approved'))).toBe(true)
    expect(results.some((text) => text.includes(UNANSWERED_TOOL_RESULT))).toBe(true)
    expect(deleted).toHaveLength(0)
  })

  it('refuses an answer that arrives after the stop', async () => {
    const { driver, conversation, request, say } = await rig()
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    await cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER })

    const late = await resumeTurn({
      ...request([{ text: 'done' }]),
      context: USER,
      runId: paused.runId,
      toolCallId: toolCallId('call_0_0'),
      decision: { approved: true },
    })
    expect(late).toMatchObject({ status: 'failed', code: 'not-paused' })
    expect(deleted).toHaveLength(0)
  })

  it('changes nothing for a run that is not paused', async () => {
    const { driver, conversation, request, say, events } = await rig()
    await say('hello')
    const done = await runTurn(request([{ text: 'hi' }]))
    const before = await events(done.runId)
    const cancel = { driver, conversation, runId: done.runId, context: STOPPER }

    expect(await cancelPausedRun(cancel)).toBe(false)
    expect(await events(done.runId)).toStrictEqual(before)

    // Stopping twice is stopping once.
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    expect(await cancelPausedRun({ ...cancel, runId: paused.runId })).toBe(true)
    expect(await cancelPausedRun({ ...cancel, runId: paused.runId })).toBe(false)
  })

  it('ends the run without a tool message when the user moved to another branch', async () => {
    const { driver, conversation, request, say, events } = await rig()
    await say('delete my groceries note')
    const first = conversation.head
    if (first === undefined) throw new Error('no first message')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    const forked = await conversation.createBranch({
      ...USER,
      expectedHeadNodeId: conversation.head,
      fromNodeId: first,
      reason: 'edit',
      role: 'user',
      parts: [inlineText('tell me a joke', ['user-content'])],
    })
    if (!forked.ok) throw new Error('the branch was refused')

    expect(
      await cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER }),
    ).toBe(true)
    expect(conversation.head).toBe(forked.head)
    expect([...conversation.tree.nodes.values()].some((node) => node.role === 'tool')).toBe(false)
    expect(reconcile(paused.runId, await events(paused.runId)).finished).toBe(true)
  })

  it('leaves the run paused when the conversation has a newer writer, so it can be retried', async () => {
    const { driver, conversation, request, say, events } = await rig()
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    const newer = await openConversation(driver, SCOPE, {
      secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
      now: () => NOW,
    })

    await expect(
      cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER }),
    ).rejects.toBeInstanceOf(StaleEpochError)
    expect(reconcile(paused.runId, await events(paused.runId)).pausedToolCallId).toBe('call_0_0')

    expect(
      await cancelPausedRun({
        driver,
        conversation: newer,
        runId: paused.runId,
        context: STOPPER,
      }),
    ).toBe(true)
  })

  it('leaves nothing for the sweep of expired pauses to find', async () => {
    const { driver, conversation, request, say } = await rig()
    await say('delete my groceries note')
    const paused = await runTurn(request([{ calls: [asks('delete_note')] }]))
    await cancelPausedRun({ driver, conversation, runId: paused.runId, context: STOPPER })
    const expired = await findExpiredSuspensions({
      driver,
      scope: SCOPE,
      tools: [DELETE_NOTE.declaration],
      now: () => NOW + 24 * 3_600_000,
    })
    expect(expired).toHaveLength(0)
  })
})
