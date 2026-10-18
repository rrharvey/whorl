import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
} from '@rrharvey/whorl-conversation'
import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type ContentHash,
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import type { SlotDeclaration, SlotMember, SlotOperation } from '@rrharvey/whorl-slots'
import { emptySlotState, foldSlotOperations } from '@rrharvey/whorl-slots'
import { afterEach, describe, expect, it } from 'vitest'
import { secretTombstone } from './default.js'
import { resolverRegistry, type Resolver } from './resolver.js'
import { resolveTurnSlots } from './slot-assembly.js'
import { appendSlotOperation, appendSlotOperationToRun } from './state-writer.js'
import { openRun } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

/** Any 32 bytes will do here; nothing in these tests reads the hash back. */
const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const USER: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_1'),
}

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

function fakeResolver(text: string, id = 'ticket-resolver', version = '1'): Resolver {
  return {
    id,
    version,
    async resolve() {
      return {
        kind: 'inline' as const,
        mediaType: 'text/plain',
        bytes: text.length,
        hash: `sha256:${text}`,
        tags: [],
        data: text,
      }
    },
  }
}

const value = (data: string) =>
  ({
    kind: 'value' as const,
    value: {
      kind: 'inline' as const,
      mediaType: 'text/plain',
      bytes: data.length,
      hash: `sha256:${data}` as ContentHash,
      tags: [],
      data,
    },
  }) as const

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  opened.push(made)
  return made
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

describe('resolveTurnSlots', () => {
  it('returns nothing for a run with no declared slots', async () => {
    const store = driver()
    const conversation = await readied(store)
    const resolved = await resolveTurnSlots([], resolverRegistry([]), store, conversation)
    expect(resolved).toStrictEqual([])
  })

  it('passes a value member through with no resolver call', async () => {
    const store = driver()
    const conversation = await readied(store)
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'a.ts',
      member: value('contents of a'),
    }
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      op,
      USER,
      resolverRegistry([]),
    )

    const [resolved] = await resolveTurnSlots(
      [OPEN_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.slot).toBe('open-files')
    expect(resolved?.members).toHaveLength(1)
    expect(resolved?.members[0]?.key).toBe('a.ts')
    expect(resolved?.members[0]?.content.kind).toBe('inline')
    expect(resolved?.members[0]?.resolverVersion).toBeUndefined()
  })

  it('carries a declared member renderer through to the resolved slot', async () => {
    const store = driver()
    const conversation = await readied(store)
    const memberRenderer = { id: 'table-row', version: '1', render: () => 'row' }
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'a.ts',
      member: value('contents of a'),
    }
    const declaration: SlotDeclaration = { ...OPEN_FILES, memberRenderer }
    await appendSlotOperation(
      conversation,
      declaration,
      emptySlotState('set'),
      op,
      USER,
      resolverRegistry([]),
    )

    const [resolved] = await resolveTurnSlots(
      [declaration],
      resolverRegistry([]),
      store,
      conversation,
    )
    // The renderer itself, not a copy of it — `decide` calls `render` on this.
    expect(resolved?.memberRenderer).toBe(memberRenderer)
  })

  it('carries the renderer even when the slot is empty', async () => {
    const store = driver()
    const conversation = await readied(store)
    const memberRenderer = { id: 'table-row', version: '1', render: () => 'row' }
    const [resolved] = await resolveTurnSlots(
      [{ ...OPEN_FILES, memberRenderer }],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members).toStrictEqual([])
    expect(resolved?.memberRenderer).toBe(memberRenderer)
  })

  it('leaves the renderer off a slot that declares none', async () => {
    const store = driver()
    const conversation = await readied(store)
    const [resolved] = await resolveTurnSlots(
      [OPEN_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved).toStrictEqual({ slot: 'open-files', members: [] })
  })

  it('assembles a dropped secret as a tombstone rather than the value', async () => {
    const store = driver()
    const conversation = await readied(store)
    const secret = value('sk-live-1234')
    const op: SlotOperation = {
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key: 'creds.env',
      member: { kind: 'value', value: { ...secret.value, tags: ['secret'] } },
    }
    await appendSlotOperation(
      conversation,
      OPEN_FILES,
      emptySlotState('set'),
      op,
      USER,
      resolverRegistry([]),
    )

    // The whole way round: written, read back off the log, folded, assembled.
    const [resolved] = await resolveTurnSlots(
      [OPEN_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    const content = resolved?.members[0]?.content
    expect(content?.kind).toBe('dropped')
    if (content === undefined) return
    expect(secretTombstone(content)).toBe('[secret removed: text/plain, 12 bytes]')
  })

  it('resolves a ref member and records which resolver version ran', async () => {
    const store = driver()
    const conversation = await readied(store)
    const pinResolver = fakeResolver('ticket contents')
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'ticket',
      scope: 'conversation',
      initiator: 'user',
      member: { kind: 'ref', ref: 'ticket://1', versionId: 'v1' },
    }
    await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      op,
      USER,
      resolverRegistry([pinResolver]),
    )

    const [resolved] = await resolveTurnSlots(
      [TICKET],
      resolverRegistry([fakeResolver('ticket contents')]),
      store,
      conversation,
    )
    expect(resolved?.members).toHaveLength(1)
    const member = resolved?.members[0]
    expect(member?.content.kind).toBe('inline')
    expect(member?.resolverVersion).toBe('ticket-resolver@1')
    expect(member?.pin).toStrictEqual({
      kind: 'ref',
      ref: 'ticket://1',
      versionId: 'v1',
      contentHash: 'sha256:ticket contents',
    })
  })

  it('renders the fresh content and records drift, rather than failing the step', async () => {
    const store = driver()
    const conversation = await readied(store)
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'ticket',
      scope: 'conversation',
      initiator: 'user',
      member: { kind: 'ref', ref: 'ticket://1', versionId: 'v1' },
    }
    await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      op,
      USER,
      resolverRegistry([fakeResolver('the original text')]),
    )

    const [resolved] = await resolveTurnSlots(
      [TICKET],
      resolverRegistry([fakeResolver('the ticket changed underneath us')]),
      store,
      conversation,
    )
    const member = resolved?.members[0]
    // The model still gets today's real content...
    expect(member?.content.kind).toBe('inline')
    expect(member?.content.hash).toBe('sha256:the ticket changed underneath us')
    // ...but the pin on the record stays what was actually written...
    expect(member?.pin).toStrictEqual({
      kind: 'ref',
      ref: 'ticket://1',
      versionId: 'v1',
      contentHash: 'sha256:the original text',
    })
    // ...and the mismatch is on the record too.
    expect(member?.drift).toStrictEqual({
      pinnedHash: 'sha256:the original text',
      observedHash: 'sha256:the ticket changed underneath us',
    })
  })

  it('throws when no resolver is registered for the declared id', async () => {
    const store = driver()
    const conversation = await readied(store)
    const op: SlotOperation = {
      op: 'state.set',
      slot: 'ticket',
      scope: 'conversation',
      initiator: 'user',
      member: { kind: 'ref', ref: 'ticket://1', versionId: 'v1' },
    }
    await appendSlotOperation(
      conversation,
      TICKET,
      emptySlotState('register'),
      op,
      USER,
      resolverRegistry([fakeResolver('ticket contents')]),
    )

    await expect(
      resolveTurnSlots([TICKET], resolverRegistry([]), store, conversation),
    ).rejects.toThrow(/no resolver registered/)
  })

  it('throws on a declared order this build has not built yet', async () => {
    const store = driver()
    const conversation = await readied(store)
    const recency: SlotDeclaration = { ...OPEN_FILES, order: { kind: 'recency' } }

    await expect(
      resolveTurnSlots([recency], resolverRegistry([]), store, conversation),
    ).rejects.toThrow(/not built yet/)
  })

  it('keeps a set slot in insertion order', async () => {
    const store = driver()
    const conversation = await readied(store)
    for (const key of ['b.ts', 'a.ts', 'c.ts']) {
      const op: SlotOperation = {
        op: 'state.add',
        slot: 'open-files',
        scope: 'conversation',
        initiator: 'user',
        key,
        member: value(key),
      }
      // oxlint-disable-next-line eslint/no-await-in-loop
      await appendSlotOperation(
        conversation,
        OPEN_FILES,
        emptySlotState('set'),
        op,
        USER,
        resolverRegistry([]),
      )
    }

    const [resolved] = await resolveTurnSlots(
      [OPEN_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members.map((member) => member.key)).toStrictEqual(['b.ts', 'a.ts', 'c.ts'])
  })
})

/** Adds one member per key, in order, through the real write path. */
async function addFiles(
  conversation: ConversationWriter,
  declaration: SlotDeclaration,
  keys: readonly string[],
  resolvers = resolverRegistry([]),
): Promise<void> {
  for (const key of keys) {
    const member: SlotMember =
      declaration.member === 'value'
        ? value(key)
        : { kind: 'ref', ref: `file://${key}`, versionId: 'v1' }
    // oxlint-disable-next-line eslint/no-await-in-loop
    await appendSlotOperation(
      conversation,
      declaration,
      emptySlotState('set'),
      {
        op: 'state.add',
        slot: declaration.name,
        scope: 'conversation',
        initiator: 'user',
        key,
        member,
      },
      USER,
      resolvers,
    )
  }
}

describe('resolveTurnSlots against a slot with a budget', () => {
  const TWO_FILES: SlotDeclaration = {
    ...OPEN_FILES,
    budget: { maxMembers: 2, evict: 'oldest' },
  }

  it('renders the newest members and says how many it left out', async () => {
    const store = driver()
    const conversation = await readied(store)
    await addFiles(conversation, TWO_FILES, ['a.ts', 'b.ts', 'c.ts'])

    const [resolved] = await resolveTurnSlots(
      [TWO_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members.map((member) => member.key)).toStrictEqual(['b.ts', 'c.ts'])
    expect(resolved?.budgetEviction).toStrictEqual({ maxMembers: 2, evictedCount: 1 })
  })

  it('says nothing when the slot fits exactly', async () => {
    const store = driver()
    const conversation = await readied(store)
    await addFiles(conversation, TWO_FILES, ['a.ts', 'b.ts'])

    const [resolved] = await resolveTurnSlots(
      [TWO_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members).toHaveLength(2)
    expect(resolved?.budgetEviction).toBeUndefined()
  })

  it('runs no resolver for a member it is not going to show', async () => {
    const store = driver()
    const conversation = await readied(store)
    const oneFile: SlotDeclaration = {
      name: 'open-files',
      shape: 'set',
      member: 'ref',
      resolver: 'file-resolver',
      scope: 'conversation',
      addBy: ['user'],
      removeBy: ['user'],
      onRemoved: 'silent',
      budget: { maxMembers: 1, evict: 'oldest' },
    }
    await addFiles(
      conversation,
      oneFile,
      ['a.ts', 'b.ts', 'c.ts'],
      resolverRegistry([fakeResolver('contents', 'file-resolver')]),
    )

    let calls = 0
    const counting: Resolver = {
      id: 'file-resolver',
      version: '1',
      async resolve(ref, versionId) {
        calls += 1
        return await fakeResolver('contents', 'file-resolver').resolve(ref, versionId)
      },
    }
    const [resolved] = await resolveTurnSlots(
      [oneFile],
      resolverRegistry([counting]),
      store,
      conversation,
    )
    expect(resolved?.members.map((member) => member.key)).toStrictEqual(['c.ts'])
    expect(calls).toBe(1)
  })

  it('keeps an evicted member, so removing a newer one brings it back', async () => {
    const store = driver()
    const conversation = await readied(store)
    const added: SlotOperation[] = ['a.ts', 'b.ts', 'c.ts'].map((key) => ({
      op: 'state.add',
      slot: 'open-files',
      scope: 'conversation',
      initiator: 'user',
      key,
      member: value(key),
    }))
    await addFiles(conversation, TWO_FILES, ['a.ts', 'b.ts', 'c.ts'])

    await appendSlotOperation(
      conversation,
      TWO_FILES,
      foldSlotOperations('set', added),
      {
        op: 'state.remove',
        slot: 'open-files',
        scope: 'conversation',
        initiator: 'user',
        key: 'c.ts',
      },
      USER,
      resolverRegistry([]),
    )

    const [resolved] = await resolveTurnSlots(
      [TWO_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members.map((member) => member.key)).toStrictEqual(['a.ts', 'b.ts'])
    expect(resolved?.budgetEviction).toBeUndefined()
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

describe('resolveTurnSlots against a run-scoped slot', () => {
  it('resolves nothing before any run-scope write', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, {
      ...USER,
      initiator: 'system',
    })

    const [resolved] = await resolveTurnSlots(
      [RUN_FILES],
      resolverRegistry([]),
      store,
      conversation,
      run,
    )
    expect(resolved?.members).toStrictEqual([])
  })

  it('picks up a mid-run write on the very next call, with nothing flushed', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, {
      ...USER,
      initiator: 'system',
    })

    // Step 0: nothing declared yet.
    const stepZero = await resolveTurnSlots(
      [RUN_FILES],
      resolverRegistry([]),
      store,
      conversation,
      run,
    )
    expect(stepZero[0]?.members).toStrictEqual([])

    // Written mid-run, through the run's own stream — never flushed.
    const written = await appendSlotOperationToRun(
      run,
      RUN_FILES,
      emptySlotState('set'),
      {
        op: 'state.add',
        slot: 'run-files',
        scope: 'run',
        initiator: 'model',
        key: 'a.ts',
        member: value('contents of a'),
      },
      'model',
      conversation.head,
      resolverRegistry([]),
    )
    expect(written.ok).toBe(true)
    expect(run.durableSeq).toBe(0)

    // Step 1: the very next call picks it up automatically, no flush needed.
    const stepOne = await resolveTurnSlots(
      [RUN_FILES],
      resolverRegistry([]),
      store,
      conversation,
      run,
    )
    expect(stepOne[0]?.members).toHaveLength(1)
    expect(stepOne[0]?.members[0]?.key).toBe('a.ts')
  })

  it('is invisible to a run with no `run` passed at all', async () => {
    const store = driver()
    const conversation = await readied(store)
    const run = await openRun(store, conversation, {
      ...USER,
      initiator: 'system',
    })
    await appendSlotOperationToRun(
      run,
      RUN_FILES,
      emptySlotState('set'),
      {
        op: 'state.add',
        slot: 'run-files',
        scope: 'run',
        initiator: 'model',
        key: 'a.ts',
        member: value('contents of a'),
      },
      'model',
      conversation.head,
      resolverRegistry([]),
    )

    const [resolved] = await resolveTurnSlots(
      [RUN_FILES],
      resolverRegistry([]),
      store,
      conversation,
    )
    expect(resolved?.members).toStrictEqual([])
  })
})
