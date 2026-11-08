import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rrharvey/whorl-conversation'
import { conversationId, principalId, tenantId, traceId } from '@rrharvey/whorl-events'
import {
  type BlobRecord,
  type Checkpoint,
  type ConversationQuery,
  type ConversationScope,
  type VerifiedTail,
  type LogRecord,
  type OpenOptions,
  type OpenedStream,
  type StorageDriver,
  type StreamId,
} from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import type { SlotDeclaration } from '@rrharvey/whorl-slots'
import { afterEach, describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import { createProposalEmitter, proposalHookRegistry } from './hook.js'
import { NO_RESOLVERS } from './resolver.js'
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

/** `system` may both add and remove, so a permission denial can't be mistaken for a state check. */
const SYSTEM_FILES: SlotDeclaration = {
  name: 'system-files',
  shape: 'set',
  member: 'value',
  scope: 'conversation',
  addBy: ['system'],
  removeBy: ['system'],
  onRemoved: 'tombstone',
}

/** Counts driver `read` calls, so "no disk round trip between calls" is checked, not assumed. */
class ReadCountingDriver implements StorageDriver {
  reads = 0
  readonly #inner: StorageDriver

  constructor(inner: StorageDriver) {
    this.#inner = inner
  }

  open(stream: StreamId, options?: OpenOptions): Promise<OpenedStream> {
    return this.#inner.open(stream, options)
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    this.reads += 1
    return this.#inner.read(stream, fromSeq, limit)
  }

  listStreams(scope: ConversationScope): Promise<readonly StreamId[]> {
    return this.#inner.listStreams(scope)
  }

  listConversations(query: ConversationQuery): ReturnType<StorageDriver['listConversations']> {
    return this.#inner.listConversations(query)
  }

  listTenants(): ReturnType<StorageDriver['listTenants']> {
    return this.#inner.listTenants()
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return this.#inner.loadCheckpoint(reader, stream)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    return this.#inner.saveCheckpoint(reader, stream, seq)
  }

  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    return this.#inner.listCheckpoints(stream)
  }

  putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string> {
    return this.#inner.putBlob(scope, blob)
  }
  readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined> {
    return this.#inner.readBlob(scope, uri)
  }
  destroyConversation(scope: ConversationScope, verified: readonly VerifiedTail[]): Promise<void> {
    return this.#inner.destroyConversation(scope, verified)
  }

  close(): Promise<void> {
    return this.#inner.close()
  }
}

const opened: StorageDriver[] = []

function driver(): ReadCountingDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return new ReadCountingDriver(store)
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

async function readied(store: StorageDriver): Promise<ConversationWriter> {
  const conversation = await openConversation(store, SCOPE, {
    secretHashKey: SECRET_HASH_KEY,
    now: () => 1_700_000_000_000,
  })
  await conversation.appendMessage({
    ...USER,
    expectedHeadNodeId: undefined,
    role: 'user',
    parts: [],
  })
  return conversation
}

describe('createProposalEmitter', () => {
  it('tells a hook the tenant, conversation and run it is in', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const emitter = await createProposalEmitter({
      driver: store,
      conversation,
      run,
      declarations: [],
      resolvers: NO_RESOLVERS,
      context: USER,
    })
    const { context } = emitter.invocation(2, 1_700_000_000_000, [])

    expect(context.scope).toStrictEqual(SCOPE)
    expect(context.scope).not.toBe(conversation.scope)
    expect(context.runId).toBe(run.runId)
    expect(context.stepIndex).toBe(2)
  })

  it('seeds once per stream, then answers every propose call with no further driver read', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const emitter = await createProposalEmitter({
      driver: store,
      conversation,
      run,
      declarations: [SYSTEM_FILES],
      resolvers: NO_RESOLVERS,
      context: USER,
    })
    const readsAfterSeed = store.reads
    expect(readsAfterSeed).toBeGreaterThan(0)

    const { context } = emitter.invocation(0, 1_700_000_000_000, [])

    // Two calls against the same slot in one invocation. The second (a
    // remove) only succeeds if it sees the first (an add) — `checkOperation`
    // refuses a remove naming a key that isn't in the folded state, and
    // nothing here was ever re-read to find out.
    const added = await context.propose({
      op: 'state.add',
      slot: 'system-files',
      scope: 'conversation',
      initiator: 'system',
      key: 'a.ts',
      member: { kind: 'value', value: inlineText('a') },
    })
    expect(added.ok).toBe(true)

    const removed = await context.propose({
      op: 'state.remove',
      slot: 'system-files',
      scope: 'conversation',
      initiator: 'system',
      key: 'a.ts',
    })
    expect(removed.ok).toBe(true)

    // Writing a `context.state.appended` event is not itself a `read` — the
    // count from before the two `propose` calls has not moved.
    expect(store.reads).toBe(readsAfterSeed)
  })

  it('tracks emitted event ids per invocation, denial included', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const emitter = await createProposalEmitter({
      driver: store,
      conversation,
      run,
      declarations: [SYSTEM_FILES],
      resolvers: NO_RESOLVERS,
      context: USER,
    })

    const { context, emittedEventIds } = emitter.invocation(0, 1_700_000_000_000, [])
    const added = await context.propose({
      op: 'state.add',
      slot: 'system-files',
      scope: 'conversation',
      initiator: 'system',
      key: 'a.ts',
      member: { kind: 'value', value: inlineText('a') },
    })
    // `user` cannot add to this slot — a denial, still tracked.
    const denied = await context.propose({
      op: 'state.add',
      slot: 'system-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'b.ts',
      member: { kind: 'value', value: inlineText('b') },
    })
    expect(denied.ok).toBe(false)

    expect(emittedEventIds).toStrictEqual([added.eventId, denied.eventId])
  })

  it('throws when a hook proposes an operation against an undeclared slot', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, { ...USER, initiator: 'system' })

    const emitter = await createProposalEmitter({
      driver: store,
      conversation,
      run,
      declarations: [],
      resolvers: NO_RESOLVERS,
      context: USER,
    })
    const { context } = emitter.invocation(0, 1_700_000_000_000, [])

    await expect(
      context.propose({
        op: 'state.clear',
        slot: 'no-such-slot',
        scope: 'conversation',
        initiator: 'system',
      }),
    ).rejects.toThrow(/no slot named/)
  })
})

describe('proposalHookRegistry', () => {
  it('throws when two hooks share an id', () => {
    const hook = { id: 'dup', version: '1', async run() {} }
    expect(() => proposalHookRegistry([hook, { ...hook }])).toThrow(/same id/)
  })
})
