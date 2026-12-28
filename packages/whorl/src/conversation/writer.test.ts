import {
  conversationId,
  nodeId,
  principalId,
  tenantId,
  traceId,
  type ContentHash,
  type ContentPart,
  type NodeId,
} from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import { StaleEpochError, type ConversationScope, type StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppendMessageCommand, CommandContext } from './commands.js'
import { secretHasher, type SecretHashKey } from './content.js'
import { conversationAgent, listAgentConversations } from './agents.js'
import {
  CONVERSATION_AGENT_BOUND,
  CONVERSATION_ARCHIVED,
  CONVERSATION_UNARCHIVED,
  MESSAGE_APPENDED,
} from './events.js'
import { currentPath, foldStream } from './fold.js'
import type { MessageNode } from './node.js'
import { openConversation, type ConversationWriter } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const CONTEXT: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }

const open = (store: StorageDriver): Promise<ConversationWriter> =>
  // A fixed clock, so a test never depends on how long it took to run.
  openConversation(store, SCOPE, {
    now: () => 1_700_000_000_000,
    secretHashKey: SECRET_HASH_KEY,
  })

const text = (value: string, hash: ContentHash = 'sha256:d1g3st'): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: value.length,
  hash,
  tags: [],
  data: value,
})

const send = (
  head: NodeId | undefined,
  value: string,
  extra: Partial<AppendMessageCommand> = {},
): AppendMessageCommand => ({
  ...CONTEXT,
  expectedHeadNodeId: head,
  role: 'user',
  parts: [text(value)],
  ...extra,
})

/** Every driver a test opened, closed afterwards whatever the test did. */
const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  opened.push(made)
  return made
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

const said = (node: MessageNode): string =>
  node.parts.map((part) => (part.kind === 'inline' ? part.data : `<${part.kind}>`)).join('')

const transcript = (writer: ConversationWriter): string[] => currentPath(writer.tree).map(said)

describe('appendMessage', () => {
  it('appends at the head and moves it', async () => {
    const writer = await open(driver())

    const first = await writer.appendMessage(send(undefined, 'hello'))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(writer.head).toBe(first.head)

    const second = await writer.appendMessage(send(first.head, 'again'))
    expect(second.ok).toBe(true)
    expect(transcript(writer)).toStrictEqual(['hello', 'again'])
  })

  it('rejects a send from a stale tab, and says what the head actually is', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    await writer.appendMessage(send(first.head, 'from tab one'))

    // Tab two still believes the head is the first message.
    const stale = await writer.appendMessage(send(first.head, 'from tab two'))
    expect(stale).toStrictEqual({
      ok: false,
      reason: 'stale-head',
      actualHead: writer.head,
    })
    expect(transcript(writer)).toStrictEqual(['hello', 'from tab one'])
  })

  it('rejects a first send when the conversation is not empty after all', async () => {
    const writer = await open(driver())
    await writer.appendMessage(send(undefined, 'hello'))

    const stale = await writer.appendMessage(send(undefined, 'I thought this was new'))
    expect(stale.ok).toBe(false)
  })

  it('writes nothing when it rejects', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))
    await writer.appendMessage(send(nodeId('never-existed'), 'rejected'))

    expect(await store.read(writer.stream, 1, 100)).toHaveLength(1)
  })

  it('names the event it wrote, so a caller can point `causedBy` at it', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')

    const [record] = await store.read(writer.stream, first.seq, 1)
    const decoded = record === undefined ? undefined : decodeEvent(record.bytes)
    if (decoded?.ok !== true) throw new Error('the record should decode')
    expect(first.eventId).toBe(decoded.value.id)
  })

  it('keeps concurrent sends from both landing on the same head', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')

    // Both are issued before either has landed. One has to lose.
    const [a, b] = await Promise.all([
      writer.appendMessage(send(first.head, 'tab one')),
      writer.appendMessage(send(first.head, 'tab two')),
    ])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect(transcript(writer)).toHaveLength(2)
  })
})

const types = async (store: StorageDriver, writer: ConversationWriter): Promise<string[]> =>
  (await store.read(writer.stream, 1, 100)).map((record) => {
    const decoded = decodeEvent(record.bytes)
    return decoded.ok ? decoded.value.type : 'unreadable'
  })

describe('binding a conversation to an agent', () => {
  it('writes the binding at seq 1, in the batch with the first message', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello', { agent: 'weather' }))
    expect(first.ok && first.seq).toBe(2)
    expect(writer.agent).toBe('weather')
    expect(await types(store, writer)).toStrictEqual([CONVERSATION_AGENT_BOUND, MESSAGE_APPENDED])
    expect(await conversationAgent(store, SCOPE)).toBe('weather')
  })

  it('keeps the binding when the conversation is opened again', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello', { agent: 'weather' }))
    await writer.close()
    expect((await open(store)).agent).toBe('weather')
  })

  it('refuses a message for another agent and writes nothing', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello', { agent: 'weather' }))
    if (!first.ok) throw new Error('setup failed')
    const refused = await writer.appendMessage(send(first.head, 'hi', { agent: 'notes' }))
    expect(refused).toStrictEqual({ ok: false, reason: 'other-agent', agent: 'weather' })
    expect(await store.read(writer.stream, 1, 100)).toHaveLength(2)
  })

  it('accepts a message that names the bound agent, or none, without a second binding', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello', { agent: 'weather' }))
    if (!first.ok) throw new Error('setup failed')
    const second = await writer.appendMessage(send(first.head, 'again', { agent: 'weather' }))
    if (!second.ok) throw new Error('second send refused')
    const third = await writer.appendMessage(send(second.head, 'and again'))
    expect(third.ok).toBe(true)
    expect(await types(store, writer)).toStrictEqual([
      CONVERSATION_AGENT_BOUND,
      MESSAGE_APPENDED,
      MESSAGE_APPENDED,
      MESSAGE_APPENDED,
    ])
  })

  it('binds nothing once a conversation has messages, since only seq 1 may hold it', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    const second = await writer.appendMessage(send(first.head, 'again', { agent: 'weather' }))
    expect(second.ok).toBe(true)
    expect(writer.agent).toBeUndefined()
    expect(await conversationAgent(store, SCOPE)).toBeUndefined()
  })

  it('writes no binding when a stale head refuses the first message', async () => {
    const store = driver()
    const writer = await open(store)
    const refused = await writer.appendMessage(
      send(nodeId('never-existed'), 'hello', { agent: 'weather' }),
    )
    expect(refused.ok).toBe(false)
    expect(writer.agent).toBeUndefined()
    expect(await store.read(writer.stream, 1, 100)).toHaveLength(0)
  })
})

describe('listAgentConversations', () => {
  async function start(store: StorageDriver, id: string, agent: string | undefined): Promise<void> {
    const writer = await openConversation(
      store,
      { tenantId: SCOPE.tenantId, conversationId: conversationId(id) },
      { secretHashKey: SECRET_HASH_KEY, principal: CONTEXT.principal },
    )
    await writer.appendMessage(send(undefined, 'hello', agent === undefined ? {} : { agent }))
    await writer.close()
  }

  it('lists the conversations bound to one agent', async () => {
    const store = driver()
    await start(store, 'conv_a', 'weather')
    await start(store, 'conv_b', 'notes')
    await start(store, 'conv_c', undefined)
    await start(store, 'conv_d', 'weather')

    const weather = await listAgentConversations(store, {
      tenantId: SCOPE.tenantId,
      agent: 'weather',
      order: 'id',
    })
    expect(weather).toStrictEqual(['conv_a', 'conv_d'])
  })

  it('counts unbound conversations as the agent unboundAs names', async () => {
    const store = driver()
    await start(store, 'conv_a', 'weather')
    await start(store, 'conv_b', 'notes')
    await start(store, 'conv_c', undefined)

    const listed = await listAgentConversations(store, {
      tenantId: SCOPE.tenantId,
      agent: 'weather',
      unboundAs: 'weather',
    })
    expect(listed.toSorted()).toStrictEqual(['conv_a', 'conv_c'])
  })

  it('pages past conversations of other agents to fill the limit', async () => {
    const store = driver()
    for (let index = 0; index < 120; index += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- setup, in order
      await start(
        store,
        `conv_${String(index).padStart(3, '0')}`,
        index < 110 ? 'notes' : 'weather',
      )
    }
    const listed = await listAgentConversations(store, {
      tenantId: SCOPE.tenantId,
      agent: 'weather',
      order: 'id',
      limit: 5,
    })
    expect(listed).toStrictEqual(['conv_110', 'conv_111', 'conv_112', 'conv_113', 'conv_114'])
  })
})

describe('createBranch', () => {
  it('forks from an old node and moves the head to the new message', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    const second = await writer.appendMessage(send(first.head, 'the answer'))
    if (!second.ok) throw new Error('setup failed')

    const forked = await writer.createBranch({
      ...CONTEXT,
      expectedHeadNodeId: second.head,
      fromNodeId: first.head,
      reason: 'regenerate',
      role: 'user',
      parts: [text('another answer')],
    })
    expect(forked.ok).toBe(true)
    expect(writer.tree.branches).toStrictEqual([{ fromNodeId: first.head, reason: 'regenerate' }])
    expect(transcript(writer)).toStrictEqual(['hello', 'another answer'])
    // The abandoned branch is still there. The tree is append-only.
    expect(writer.tree.nodes.size).toBe(3)
  })

  it('costs one flush for both events', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')

    const forked = await writer.createBranch({
      ...CONTEXT,
      expectedHeadNodeId: first.head,
      fromNodeId: first.head,
      reason: 'fork',
      role: 'user',
      parts: [text('down another road')],
    })
    if (!forked.ok) throw new Error('the fork should have applied')
    // `branch.created` took seq 2 and `message.appended` took seq 3.
    expect(forked.seq).toBe(3)

    // Two events, one id back: the one that moved the head.
    const [record] = await store.read(writer.stream, forked.seq, 1)
    const decoded = record === undefined ? undefined : decodeEvent(record.bytes)
    if (decoded?.ok !== true) throw new Error('the record should decode')
    expect(decoded.value.type).toBe(MESSAGE_APPENDED)
    expect(forked.eventId).toBe(decoded.value.id)
  })

  it('rejects a fork issued against a stale head', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    await writer.appendMessage(send(first.head, 'the answer'))

    const forked = await writer.createBranch({
      ...CONTEXT,
      expectedHeadNodeId: first.head,
      fromNodeId: first.head,
      reason: 'edit',
      role: 'user',
      parts: [text('edited')],
    })
    expect(forked.ok).toBe(false)
  })
})

describe('movePath', () => {
  it('rewinds the head without appending', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    const second = await writer.appendMessage(send(first.head, 'the answer'))
    if (!second.ok) throw new Error('setup failed')

    const moved = await writer.movePath({
      ...CONTEXT,
      expectedHeadNodeId: second.head,
      toNodeId: first.head,
    })
    expect(moved.ok).toBe(true)
    expect(writer.head).toBe(first.head)
    expect(writer.tree.nodes.size).toBe(2)
  })

  it('rejects a resume that arrives after the user rewound', async () => {
    const writer = await open(driver())
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    const second = await writer.appendMessage(send(first.head, 'the answer'))
    if (!second.ok) throw new Error('setup failed')
    await writer.movePath({ ...CONTEXT, expectedHeadNodeId: second.head, toNodeId: first.head })

    // A suspended run wakes up and tries to continue from where it left off.
    const resumed = await writer.appendMessage(
      send(second.head, 'continuing', { initiator: 'model' }),
    )
    expect(resumed).toStrictEqual({ ok: false, reason: 'stale-head', actualHead: first.head })
    expect(writer.tree.nodes.size).toBe(2)
  })

  it('throws on a node this conversation never had', async () => {
    const writer = await open(driver())
    await expect(
      writer.movePath({ ...CONTEXT, expectedHeadNodeId: undefined, toNodeId: nodeId('elsewhere') }),
    ).rejects.toThrow('is not a node in this conversation')
  })
})

describe('catching up with another writer', () => {
  it('reads what the other writer wrote, and says when there is nothing new', async () => {
    const store = driver()
    const behind = await open(store)
    expect(await behind.catchUp(store)).toBe(false)

    const other = await open(store)
    const first = await other.appendMessage(send(undefined, 'one', { agent: 'notes' }))
    if (!first.ok) throw new Error('expected the write to land')
    expect(behind.empty).toBe(true)

    expect(await behind.catchUp(store)).toBe(true)
    expect(behind.head).toBe(first.head)
    expect(behind.agent).toBe('notes')
    expect(behind.empty).toBe(false)
    expect(await behind.catchUp(store)).toBe(false)

    const second = await other.appendMessage(send(first.head, 'two'))
    if (!second.ok) throw new Error('expected the write to land')
    expect(await behind.catchUp(store)).toBe(true)
    expect(currentPath(behind.tree)).toHaveLength(2)
  })

  it('does not take the conversation back, so its own write is still rejected', async () => {
    const store = driver()
    const behind = await open(store)
    const other = await open(store)
    const first = await other.appendMessage(send(undefined, 'one'))
    if (!first.ok) throw new Error('expected the write to land')

    await behind.catchUp(store)
    await expect(behind.appendMessage(send(first.head, 'two'))).rejects.toThrow(StaleEpochError)
    expect((await other.appendMessage(send(first.head, 'two'))).ok).toBe(true)
  })

  it('does not mistake its own write in flight for someone else’s', async () => {
    const store = driver()
    const writer = await open(store)
    const writing = writer.appendMessage(send(undefined, 'one'))
    expect(await writer.catchUp(store)).toBe(false)
    expect((await writing).ok).toBe(true)
  })
})

describe('reopening', () => {
  it('rebuilds the same tree from the log', async () => {
    const store = driver()
    const first = await open(store)
    const a = await first.appendMessage(send(undefined, 'hello'))
    if (!a.ok) throw new Error('setup failed')
    const b = await first.appendMessage(send(a.head, 'the answer'))
    if (!b.ok) throw new Error('setup failed')
    await first.createBranch({
      ...CONTEXT,
      expectedHeadNodeId: b.head,
      fromNodeId: a.head,
      reason: 'regenerate',
      role: 'user',
      parts: [text('another answer')],
    })
    await first.close()

    const resumed = await open(store)
    expect(resumed.head).toBe(first.head)
    expect(resumed.tree.nodes.size).toBe(first.tree.nodes.size)
    expect(resumed.tree.branches).toStrictEqual(first.tree.branches)
    expect(transcript(resumed)).toStrictEqual(transcript(first))
  })

  it('appends after the tail it recovered', async () => {
    const store = driver()
    const first = await open(store)
    const a = await first.appendMessage(send(undefined, 'hello'))
    if (!a.ok) throw new Error('setup failed')
    await first.close()

    const resumed = await open(store)
    const next = await resumed.appendMessage(send(a.head, 'again'))
    expect(next.ok).toBe(true)
    if (!next.ok) return
    expect(next.seq).toBe(2)
  })
})

describe('content tags at emit', () => {
  it('tags an untagged part with what its role implies', async () => {
    const writer = await open(driver())
    await writer.appendMessage(send(undefined, 'hello'))
    expect(currentPath(writer.tree)[0]?.parts[0]?.tags).toStrictEqual(['user-content'])
  })

  it('leaves a tag the caller set alone, because hosts may be stricter', async () => {
    const writer = await open(driver())
    await writer.appendMessage(
      send(undefined, 'hello', { parts: [{ ...text('hello'), tags: ['internal'] }] }),
    )
    expect(currentPath(writer.tree)[0]?.parts[0]?.tags).toStrictEqual(['internal'])
  })

  it('drops a secret before it reaches the log, keeping the proof', async () => {
    const store = driver()
    const writer = await open(store)
    const plain: ContentHash = `sha256:${'d'.repeat(64)}`
    const secret = { ...text('hunter2', plain), tags: ['secret' as const] }
    await writer.appendMessage(send(undefined, 'hunter2', { parts: [secret] }))

    const part = currentPath(writer.tree)[0]?.parts[0]
    expect(part?.kind).toBe('dropped')
    expect(part?.bytes).toBe(7)
    // The hash it keeps is keyed, so it is still proof that something was here
    // but no longer a way to recover the value by hashing guesses.
    expect(part?.hash).toBe(secretHasher(SECRET_HASH_KEY)(plain))
    expect(part?.hash).not.toBe(plain)

    const [record] = await store.read(writer.stream, 1, 10)
    expect(new TextDecoder().decode(record?.bytes)).not.toContain('hunter2')
  })

  it('refuses to open with a key too short to protect anything', async () => {
    await expect(
      openConversation(driver(), SCOPE, { secretHashKey: { id: 'k1', key: new Uint8Array(8) } }),
    ).rejects.toThrow(TypeError)
  })

  it('tags a reasoning block internal whatever the role', async () => {
    const writer = await open(driver())
    await writer.appendMessage(
      send(undefined, 'the answer', {
        role: 'assistant',
        reasoning: { provider: 'anthropic', block: text('signed thinking') },
      }),
    )
    const node = currentPath(writer.tree)[0]
    expect(node?.parts[0]?.tags).toStrictEqual(['model-output'])
    expect(node?.reasoning?.block.tags).toStrictEqual(['internal'])
  })
})

describe('archiving a conversation', () => {
  it('archives and unarchives, and the fold reads whichever came last', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('first message did not land')
    expect(writer.archived).toBe(false)

    const archived = await writer.archive(CONTEXT)
    expect(archived).toMatchObject({ ok: true, seq: 2 })
    expect(writer.archived).toBe(true)
    expect((await foldStream(store, writer.stream)).archived).toBe(true)

    const unarchived = await writer.unarchive(CONTEXT)
    expect(unarchived).toMatchObject({ ok: true, seq: 3 })
    expect(writer.archived).toBe(false)
    expect((await foldStream(store, writer.stream)).archived).toBe(false)

    const written = (await store.read(writer.stream, 1, 10)).map((record) => {
      const decoded = decodeEvent(record.bytes)
      return decoded.ok ? [decoded.value.type, decoded.value.payload] : undefined
    })
    expect(written).toEqual([
      [MESSAGE_APPENDED, expect.anything()],
      [CONVERSATION_ARCHIVED, {}],
      [CONVERSATION_UNARCHIVED, {}],
    ])
    await writer.close()
  })

  it('writes nothing when the conversation is already where the caller asked', async () => {
    const store = driver()
    const writer = await open(store)
    expect(await writer.unarchive(CONTEXT)).toStrictEqual({ ok: false, reason: 'not-archived' })
    await writer.archive(CONTEXT)
    expect(await writer.archive(CONTEXT)).toStrictEqual({ ok: false, reason: 'already-archived' })
    expect(await store.read(writer.stream, 1, 10)).toHaveLength(1)
    await writer.close()
  })

  it('leaves an archived conversation open to messages, and still archived after one', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.archive(CONTEXT)
    const landed = await writer.appendMessage(send(undefined, 'still here'))
    expect(landed.ok).toBe(true)
    expect(writer.archived).toBe(true)
    expect(transcript(writer)).toEqual(['still here'])
    await writer.close()
  })

  it('refuses both on a deleted conversation', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    expect(await writer.archive(CONTEXT)).toStrictEqual({ ok: false, reason: 'deleted' })
    expect(await writer.unarchive(CONTEXT)).toStrictEqual({ ok: false, reason: 'deleted' })
    await writer.close()
  })
})
