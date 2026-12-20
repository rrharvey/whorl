import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import { secretHasher } from '../conversation/content.js'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type ContentHash,
} from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { type SlotDeclaration, type SlotOperation } from '../slots/index.js'
import { emptySlotState } from '../slots/fold.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { ContextStateAppendedPayload } from './events.js'
import { readStream } from './read.js'
import { NO_RESOLVERS, resolverRegistry, type Resolver } from './resolver.js'
import { foldConversationSlotState, foldRunSlotState } from './state-reader.js'
import { appendSlotOperation, appendSlotOperationToRun } from './state-writer.js'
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

const TICKET: SlotDeclaration = {
  name: 'ticket',
  shape: 'register',
  member: 'ref',
  resolver: 'ticket-resolver',
  scope: 'conversation',
  addBy: ['user'],
  removeBy: ['user'],
  onRemoved: 'silent',
}

/** A resolver that always returns `text`, and remembers whether it was called. */
function fakeResolver(text: string): Resolver & { called: boolean } {
  const resolver = {
    id: 'ticket-resolver',
    version: 'test@1',
    called: false,
    async resolve() {
      resolver.called = true
      return {
        kind: 'inline' as const,
        mediaType: 'text/plain',
        bytes: text.length,
        hash: `sha256:${text}` as ContentHash,
        tags: [],
        data: text,
      }
    },
  }
  return resolver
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
  openConversation(store, SCOPE, { secretHashKey: SECRET_HASH_KEY, now: () => 1_700_000_000_000 })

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

/** A value member holding something tagged as a credential. */
const secretValue = (text: string) =>
  ({
    kind: 'value' as const,
    value: {
      kind: 'inline' as const,
      mediaType: 'text/plain',
      bytes: text.length,
      hash: 'sha256:x' as ContentHash,
      tags: ['secret' as const],
      data: text,
    },
  }) as const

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
      NO_RESOLVERS,
    )
    expect(result.ok).toBe(true)

    const state = await foldNow(conversation, store)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['a.ts'])
  })

  it('drops a secret out of a value member instead of writing it down', async () => {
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
      {
        op: 'state.add',
        slot: 'open-files',
        scope: 'conversation',
        initiator: 'user',
        key: 'creds.env',
        member: secretValue('sk-live-1234'),
      },
      USER,
      NO_RESOLVERS,
    )

    const state = await foldNow(conversation, store)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    const member = state.members.get('creds.env')
    // It reads back as a member, still describing what was there — just with
    // nothing anyone could recover the value from.
    expect(member?.kind).toBe('value')
    if (member?.kind !== 'value') return
    expect(member.value.kind).toBe('dropped')
    expect(member.value).not.toHaveProperty('data')
    expect(member.value.bytes).toBe(12)
    expect(member.value.hash).toBe(secretHasher(SECRET_HASH_KEY)('sha256:x'))

    const events = await readStream(store, conversation.stream)
    expect(JSON.stringify(events)).not.toContain('sk-live-1234')
  })

  it('drops a secret out of a value member the operation is refused for', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })

    // The ticket slot takes a ref member, so a value member is refused. The
    // refusal is still a permanent record of what was attempted, which is the
    // easy place to leave a credential behind.
    const refused = await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      {
        op: 'state.set',
        slot: 'ticket',
        scope: 'conversation',
        initiator: 'user',
        member: secretValue('sk-live-1234'),
      },
      USER,
      NO_RESOLVERS,
    )
    expect(refused.ok).toBe(false)
    if (refused.ok) return
    expect(refused.reason).toContain('not "value"')

    const events = await readStream(store, conversation.stream)
    expect(JSON.stringify(events)).not.toContain('sk-live-1234')
    expect(JSON.stringify(events)).toContain('hmac-sha256:k1:')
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
      NO_RESOLVERS,
    )

    const state = await foldNow(conversation, store)
    // removeBy is ['user'], so a model-initiated remove must be denied.
    const denied = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      state,
      remove('a.ts', 'model'),
      MODEL,
      NO_RESOLVERS,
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
      NO_RESOLVERS,
    )

    const state = await foldNow(conversation, store)
    const allowed = await appendSlotOperation(
      conversation,
      OPEN_FILES,
      state,
      remove('a.ts', 'user'),
      USER,
      NO_RESOLVERS,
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
      NO_RESOLVERS,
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
      NO_RESOLVERS,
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

const setTicket = (versionId: string): SlotOperation => ({
  op: 'state.set',
  slot: 'ticket',
  scope: 'conversation',
  initiator: 'user',
  member: { kind: 'ref', ref: 'ticket://1', versionId },
})

describe('appendSlotOperation pins a ref member', () => {
  it('records the resolver output hash as contentHash', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })

    const resolver = fakeResolver('ticket contents')
    const result = await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      setTicket('v1'),
      USER,
      resolverRegistry([resolver]),
    )
    expect(result.ok).toBe(true)
    expect(resolver.called).toBe(true)

    const events = await readStream(store, conversation.stream)
    const appended = events.find((event) => event.type === 'context.state.appended')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const payload = appended?.payload as ContextStateAppendedPayload
    expect(payload.op).toBe('state.set')
    if (payload.op !== 'state.set') return
    expect(payload.member).toStrictEqual({
      kind: 'ref',
      ref: 'ticket://1',
      versionId: 'v1',
      contentHash: 'sha256:ticket contents',
    })
  })

  it('never calls the resolver for a write the framework denies', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })

    const resolver = fakeResolver('ticket contents')
    // `addBy` is ['user'], so a model-initiated set must be denied.
    const op: SlotOperation = { ...setTicket('v1'), initiator: 'model' }
    const result = await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      op,
      MODEL,
      resolverRegistry([resolver]),
    )
    expect(result.ok).toBe(false)
    expect(resolver.called).toBe(false)
  })
})

const RUN_FILES: SlotDeclaration = {
  name: 'run-files',
  shape: 'set',
  member: 'value',
  scope: 'run',
  addBy: ['model', 'user'],
  removeBy: ['user'],
  onRemoved: 'tombstone',
}

const addRunFile = (
  key: string,
  text: string,
  initiator: CommandContext['initiator'],
): SlotOperation => ({
  op: 'state.add',
  slot: 'run-files',
  scope: 'run',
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

describe('appendSlotOperationToRun', () => {
  it('records an allowed operation and folds it back via foldRunSlotState', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const result = await appendSlotOperationToRun(
      run,
      RUN_FILES,
      emptySlotState('set'),
      addRunFile('a.ts', 'contents of a', 'model'),
      'model',
      conversation.head,
      NO_RESOLVERS,
    )
    expect(result.ok).toBe(true)

    const state = foldRunSlotState(conversation.tree, conversation.head, RUN_FILES, run.ownEvents)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect([...state.members.keys()]).toStrictEqual(['a.ts'])
  })

  it('is invisible to a conversation-scope fold of the same events', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })
    await appendSlotOperationToRun(
      run,
      RUN_FILES,
      emptySlotState('set'),
      addRunFile('a.ts', 'a', 'model'),
      'model',
      conversation.head,
      NO_RESOLVERS,
    )

    const state = foldConversationSlotState(
      conversation.tree,
      conversation.head,
      RUN_FILES,
      run.ownEvents,
    )
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect(state.members.size).toBe(0)
  })

  it('is invisible to a second, fresh run on the same conversation', async () => {
    const store = driver()
    const conversation = await open(store)
    await conversation.appendMessage({
      ...USER,
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    const firstRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    await appendSlotOperationToRun(
      firstRun,
      RUN_FILES,
      emptySlotState('set'),
      addRunFile('a.ts', 'a', 'model'),
      'model',
      conversation.head,
      NO_RESOLVERS,
    )
    await firstRun.close()

    const secondRun = await openRun(store, conversation, { ...USER, initiator: 'system' })
    const secondRunEvents = await readStream(store, secondRun.stream)
    const state = foldRunSlotState(conversation.tree, conversation.head, RUN_FILES, [
      ...secondRunEvents,
      ...secondRun.ownEvents,
    ])
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect(state.members.size).toBe(0)
  })

  it('does not survive a fork away from the node it was anchored to', async () => {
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

    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })
    // Written while the head is on the branch that is about to be abandoned.
    await appendSlotOperationToRun(
      run,
      RUN_FILES,
      emptySlotState('set'),
      addRunFile('a.ts', 'a', 'model'),
      'model',
      conversation.head,
      NO_RESOLVERS,
    )

    const forked = await conversation.createBranch({
      ...USER,
      expectedHeadNodeId: second.head,
      fromNodeId: first.head,
      reason: 'edit',
      role: 'user',
      parts: [],
    })
    expect(forked.ok).toBe(true)

    const state = foldRunSlotState(conversation.tree, conversation.head, RUN_FILES, run.ownEvents)
    expect(state.shape).toBe('set')
    if (state.shape !== 'set') return
    expect(state.members.size).toBe(0)
  })
})
