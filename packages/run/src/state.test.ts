import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rharvey/whorl-conversation'
import { conversationId, principalId, tenantId, traceId } from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { emptySlotState, type SlotDeclaration, type SlotOperation } from '@rharvey/whorl-slots'
import { afterEach, describe, expect, it } from 'vitest'
import { readStream } from './read.js'
import { foldConversationSlotState } from './state-reader.js'
import { appendSlotOperation } from './state-writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}

const MODEL: CommandContext = { ...USER, initiator: 'model' }

const OPEN_FILES: SlotDeclaration = {
  name: 'open-files',
  shape: 'set',
  member: 'value',
  scope: 'conversation',
  addBy: ['model', 'user'],
  removeBy: ['user'],
  onRemoved: 'tombstone',
}

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  opened.push(made)
  return made
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

const open = (store: StorageDriver): Promise<ConversationWriter> =>
  openConversation(store, SCOPE, { now: () => 1_700_000_000_000 })

const add = (key: string, text: string, initiator: CommandContext['initiator']): SlotOperation => ({
  op: 'state.add',
  slot: 'open-files',
  scope: 'conversation',
  initiator,
  key,
  member: {
    kind: 'value',
    value: {
      kind: 'inline',
      mediaType: 'text/plain',
      bytes: text.length,
      hash: 'sha256:x',
      tags: [],
      data: text,
    },
  },
})

const remove = (key: string, initiator: CommandContext['initiator']): SlotOperation => ({
  op: 'state.remove',
  slot: 'open-files',
  scope: 'conversation',
  initiator,
  key,
})

async function foldNow(conversation: ConversationWriter, store: StorageDriver) {
  const events = await readStream(store, conversation.stream)
  return foldConversationSlotState(conversation.tree, conversation.head, OPEN_FILES, events)
}

describe('appendSlotOperation while idle', () => {
  it('records an allowed operation and folds it back', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })

    const result = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      add('a.ts', 'contents of a', 'model'),
      MODEL,
    )
    expect(result.ok).toBe(true)

    const state = await foldNow(conversation, store)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['a.ts'])
  })

  it('denies an operation an initiator is not allowed to make, and records why', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      add('a.ts', 'a', 'model'),
      MODEL,
    )

    const state = await foldNow(conversation, store)
    // removeBy is ['user'], so a model-initiated remove must be denied.
    const denied = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      state,
      remove('a.ts', 'model'),
      MODEL,
    )
    expect(denied.ok).toBe(false)
    if (denied.ok) return
    expect(denied.reason).toContain('may not remove')

    // Denied means nothing changed.
    const after = await foldNow(conversation, store)
    expect(after.shape).toBe('set')
    if (after.shape !== 'set') return
    expect([...after.members.keys()]).toStrictEqual(['a.ts'])
  })

  it('lets an allowed initiator do what a denied one could not', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      add('a.ts', 'a', 'model'),
      MODEL,
    )

    const state = await foldNow(conversation, store)
    const allowed = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      state,
      remove('a.ts', 'user'),
      USER,
    )
    expect(allowed.ok).toBe(true)

    const after = await foldNow(conversation, store)
    expect(after.shape).toBe('set')
    if (after.shape !== 'set') return
    expect(after.members.size).toBe(0)
  })

  it('reproduces the same state after reopening the conversation', async () => {
    const store = driver()
    const first = await open(store)
    await first.appendMessage({ ...USER, expectedHeadNodeId: undefined, role: 'user', parts: [] })
    await appendSlotOperation(
      first,
      OPEN_FILES,
      emptySlotState('set'),
      add('a.ts', 'a', 'model'),
      MODEL,
    )
    await first.close()

    const resumed = await open(store)
    const state = await foldNow(resumed, store)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['a.ts'])
  })
})

describe('forking excludes slot operations from the abandoned branch', () => {
  it('does not see an operation written after the fork point on the old branch', async () => {
    const store = driver()
    const conversation = await open(store)
    const first = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    if (!first.ok) throw new Error('setup failed')

    const second = await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: first.head,
      role: 'user',
      parts: [],
    })
    if (!second.ok) throw new Error('setup failed')

    // Written while the head is on the branch that is about to be abandoned.
    const onOldBranch = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      add('a.ts', 'a', 'model'),
      MODEL,
    )
    expect(onOldBranch.ok).toBe(true)

    // Fork from the first message, away from the second and the slot op after it.
    const forked = await conversation.createBranch({
      ...USER,
      expectedHeadNodeId: second.head,
      fromNodeId: first.head,
      reason: 'edit',
      role: 'user',
      parts: [],
    })
    expect(forked.ok).toBe(true)

    const state = await foldNow(conversation, store)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect(state.members.size).toBe(0)
  })
})
