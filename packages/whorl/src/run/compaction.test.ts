import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
  type ToolCall,
} from '../conversation/index.js'
import { conversationId, principalId, tenantId, toolCallId, traceId } from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import {
  compactRange,
  resolveActiveSubstitutions,
  type CompactionRangeRequest,
} from './compaction.js'
import { inlineText } from './content.js'
import {
  CONTEXT_COMPACTED,
  CONTEXT_COMPACTED_VERSION,
  type ContextCompactedPayload,
} from './events.js'
import { fakeModel } from './fake-model.js'
import { readStream } from './read.js'
import type { ProviderRequest, RenderInput, Renderer, ModelSettings } from './render.js'
import { openRun } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}

const MODEL_SETTINGS: ModelSettings = { maxOutputTokens: 64 }

/** A renderer with nothing in it but JSON, same shape `loop.test.ts` uses. */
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

async function open(store: StorageDriver): Promise<ConversationWriter> {
  return openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => 1_700_000_000_000,
  })
}

describe('resolveActiveSubstitutions', () => {
  it('finds a context.compacted written on one run’s stream from a second, later run', async () => {
    const store = driver()
    const conversation = await open(store)
    const n1 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('one')],
    })
    if (!n1.ok) throw new Error('setup failed')
    const n2 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: n1.head,
      role: 'user',
      parts: [inlineText('two')],
    })
    if (!n2.ok) throw new Error('setup failed')
    const summary = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: n2.head,
      role: 'assistant',
      parts: [inlineText('a summary of one and two')],
    })
    if (!summary.ok) throw new Error('setup failed')

    // The run that compacted the range. Its `context.compacted` lands on its
    // own stream, and this run then closes — a later reader has no run-local
    // way to know it happened.
    const compactingRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    const staged = compactingRun.stage(CONTEXT_COMPACTED, {
      substitutions: [{ fromNodeId: n1.head, toNodeId: n2.head, summaryNodeId: summary.head }],
      runId: compactingRun.runId,
    })
    await compactingRun.flushThrough(staged.seq)
    await compactingRun.close()

    // A new run, opened long after, with no run-local memory of the compaction.
    const laterRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    expect(laterRun.runId).not.toBe(compactingRun.runId)

    const substitutions = await resolveActiveSubstitutions(
      store,
      SCOPE,
      conversation.tree,
      conversation.head,
    )
    expect(substitutions).toStrictEqual([
      { fromNodeId: n1.head, toNodeId: n2.head, summaryNodeId: summary.head },
    ])
  })

  it('excludes a substitution whose range was abandoned by a fork', async () => {
    const store = driver()
    const conversation = await open(store)
    const n1 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('one')],
    })
    if (!n1.ok) throw new Error('setup failed')
    const n2 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: n1.head,
      role: 'user',
      parts: [inlineText('two')],
    })
    if (!n2.ok) throw new Error('setup failed')
    const summary = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: n2.head,
      role: 'assistant',
      parts: [inlineText('a summary of one and two')],
    })
    if (!summary.ok) throw new Error('setup failed')

    const compactingRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    const staged = compactingRun.stage(CONTEXT_COMPACTED, {
      substitutions: [{ fromNodeId: n1.head, toNodeId: n2.head, summaryNodeId: summary.head }],
      runId: compactingRun.runId,
    })
    await compactingRun.flushThrough(staged.seq)
    await compactingRun.close()

    // Fork away from n1, abandoning n2, the summary, and everything after.
    const forked = await conversation.createBranch({
      ...USER,
      expectedHeadNodeId: summary.head,
      fromNodeId: n1.head,
      reason: 'edit',
      role: 'user',
      parts: [inlineText('a different second message')],
    })
    expect(forked.ok).toBe(true)

    const substitutions = await resolveActiveSubstitutions(
      store,
      SCOPE,
      conversation.tree,
      conversation.head,
    )
    expect(substitutions).toStrictEqual([])
  })

  it('returns nothing for a conversation with no compactions', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('hello')],
    })

    const substitutions = await resolveActiveSubstitutions(
      store,
      SCOPE,
      conversation.tree,
      conversation.head,
    )
    expect(substitutions).toStrictEqual([])
  })
})

describe('CONTEXT_COMPACTED_VERSION', () => {
  it('is 1', () => {
    expect(CONTEXT_COMPACTED_VERSION).toBe(1)
  })
})

describe('compactRange', () => {
  async function conversationWithTwoMessages(store: StorageDriver) {
    const conversation = await open(store)
    const n1 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('the first thing that happened')],
    })
    if (!n1.ok) throw new Error('setup failed')
    const n2 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: n1.head,
      role: 'assistant',
      parts: [inlineText('the second thing that happened')],
    })
    if (!n2.ok) throw new Error('setup failed')
    return { conversation, n1, n2 }
  }

  function turnFor(store: StorageDriver, conversation: ConversationWriter, adapter = fakeModel()) {
    return {
      driver: store,
      conversation,
      context: { ...USER, initiator: 'system' as const },
      renderer: jsonRenderer,
      adapter,
      model: 'fake-1',
      modelSettings: MODEL_SETTINGS,
      assembly: { budgetLimit: 100_000 },
      now: () => 1_770_000_000_000,
    }
  }

  it('produces a real child sub-run, a context.compacted on the parent naming it, and a summary node that is a real child of the prior head', async () => {
    const store = driver()
    const { conversation, n1, n2 } = await conversationWithTwoMessages(store)
    const parentRun = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const request: CompactionRangeRequest = {
      fromNodeId: n1.head,
      toNodeId: n2.head,
      instructions: 'summarize the above',
    }
    const outcome = await compactRange(
      parentRun,
      request,
      turnFor(store, conversation, fakeModel({ deltas: [{ kind: 'output', text: 'a summary' }] })),
    )
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return

    // The child's own audit trail: a real sub-run, `parentRunId` set.
    const childEvents = await readStream(store, {
      scope: 'run',
      ...SCOPE,
      runId: outcome.childRunId,
    })
    expect(childEvents.map((event) => event.type)).toStrictEqual([
      'run.started',
      'step.started',
      'context.assembled',
      'model.request.started',
      'model.response.completed',
      'step.completed',
      'run.completed',
    ])
    expect(childEvents[0]?.parentRunId).toBe(parentRun.runId)

    // The summary is a real node, appended as a child of the prior head.
    const summaryNode = conversation.tree.nodes.get(outcome.summaryNodeId)
    expect(summaryNode?.parentNodeId).toBe(n2.head)
    expect(conversation.head).toBe(outcome.summaryNodeId)

    // `context.compacted` on the *parent's* stream, naming the child's runId.
    const parentEvents = await readStream(store, parentRun.stream)
    const compacted = parentEvents.find((event) => event.type === CONTEXT_COMPACTED)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = compacted?.payload as ContextCompactedPayload
    expect(payload.runId).toBe(outcome.childRunId)
    expect(payload.substitutions).toStrictEqual([
      { fromNodeId: n1.head, toNodeId: n2.head, summaryNodeId: outcome.summaryNodeId },
    ])

    // The original messages are still in the tree — compaction never removes them.
    expect(conversation.tree.nodes.has(n1.head)).toBe(true)
    expect(conversation.tree.nodes.has(n2.head)).toBe(true)
  })

  it('returns {ok: false} and writes no context.compacted when the child turn fails', async () => {
    const store = driver()
    const { conversation, n1, n2 } = await conversationWithTwoMessages(store)
    const parentRun = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const failing = fakeModel({
      failAfter: 0,
      failure: { code: 'model-unavailable', message: 'the model broke' },
    })
    const outcome = await compactRange(
      parentRun,
      { fromNodeId: n1.head, toNodeId: n2.head, instructions: 'summarize the above' },
      turnFor(store, conversation, failing),
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('model-unavailable')

    const parentEvents = await readStream(store, parentRun.stream)
    expect(parentEvents.some((event) => event.type === CONTEXT_COMPACTED)).toBe(false)
    // No summary landed on the conversation either.
    expect(conversation.head).toBe(n2.head)
  })

  it('rejects a range whose bounds are not both on the current path', async () => {
    const store = driver()
    const { conversation, n1, n2 } = await conversationWithTwoMessages(store)
    const parentRun = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const outcome = await compactRange(
      parentRun,
      { fromNodeId: n2.head, toNodeId: n1.head, instructions: 'summarize' },
      turnFor(store, conversation),
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('invalid-range')
  })

  it('rejects a range that would split a tool call from its result', async () => {
    const store = driver()
    const conversation = await open(store)
    const n1 = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('do something')],
    })
    if (!n1.ok) throw new Error('setup failed')
    const call: ToolCall = {
      toolCallId: toolCallId('call_1'),
      name: 'echo',
      arguments: inlineText('{}', [], 'application/json'),
    }
    const assistant = await conversation.appendMessage({
      ...USER,
      initiator: 'model',
      expectedHeadNodeId: n1.head,
      role: 'assistant',
      parts: [],
      toolCalls: [call],
    })
    if (!assistant.ok) throw new Error('setup failed')
    const toolResult = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: assistant.head,
      role: 'tool',
      toolCallId: call.toolCallId,
      parts: [inlineText('ok')],
    })
    if (!toolResult.ok) throw new Error('setup failed')

    const parentRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    const outcome = await compactRange(
      parentRun,
      // Ends right at the assistant's tool call, leaving the result outside.
      { fromNodeId: n1.head, toNodeId: assistant.head, instructions: 'summarize' },
      turnFor(store, conversation),
    )
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.code).toBe('unbalanced-range')
  })
})
