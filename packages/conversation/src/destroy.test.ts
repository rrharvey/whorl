import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type ContentPart,
  type NodeId,
} from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver, StreamId } from '@rharvey/whorl-log'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppendMessageCommand, CommandContext } from './commands.js'
import type { SecretHashKey } from './content.js'
import { destroyMarkedConversation } from './destroy.js'
import { CONVERSATION_DELETION_MARKED } from './events.js'
import { foldStream } from './fold.js'
import { ConversationDeletedError, openConversation, type ConversationWriter } from './writer.js'

const SCOPE: ConversationScope = {
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
}

const STREAM: StreamId = {
  scope: 'conversation',
  tenantId: SCOPE.tenantId,
  conversationId: SCOPE.conversationId,
}

const CONTEXT: CommandContext = {
  traceId: traceId('trace_1'),
  initiator: 'user',
  principal: principalId('usr_8f3k2'),
}

const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }

const text = (value: string): ContentPart => ({
  kind: 'inline',
  mediaType: 'text/plain',
  bytes: value.length,
  hash: 'sha256:d1g3st',
  tags: [],
  data: value,
})

const send = (head: NodeId | undefined, value: string): AppendMessageCommand => ({
  ...CONTEXT,
  expectedHeadNodeId: head,
  role: 'user',
  parts: [text(value)],
})

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  opened.push(made)
  return made
}

const open = (store: StorageDriver): Promise<ConversationWriter> =>
  openConversation(store, SCOPE, {
    now: () => 1_700_000_000_000,
    secretHashKey: SECRET_HASH_KEY,
  })

afterEach(async () => {
  await Promise.all(opened.splice(0).map(async (one) => one.close()))
})

describe('marking a conversation deleted', () => {
  it('writes the mark and reports where it landed', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))

    const marked = await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    expect(marked.ok).toBe(true)
    expect(writer.deleted).toBe(true)
    const records = await store.read(STREAM, 1, 100)
    expect(records).toHaveLength(2)
  })

  it('refuses every command that touches the head', async () => {
    // The freeze is what makes destruction finish: a gate that waits for
    // readers to reach the end of a stream never gets there if the stream
    // keeps growing.
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    if (!first.ok) throw new Error('setup failed')
    const head = first.head
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const appended = await writer.appendMessage(send(head, 'after'))
    const branched = await writer.createBranch({
      ...CONTEXT,
      expectedHeadNodeId: head,
      fromNodeId: head,
      reason: 'edit',
      role: 'user',
      parts: [text('fork')],
    })
    const moved = await writer.movePath({
      ...CONTEXT,
      expectedHeadNodeId: head,
      toNodeId: head,
    })

    expect(appended).toStrictEqual({ ok: false, reason: 'deleted' })
    expect(branched).toStrictEqual({ ok: false, reason: 'deleted' })
    expect(moved).toStrictEqual({ ok: false, reason: 'deleted' })
    expect(await store.read(STREAM, 1, 100)).toHaveLength(2)
  })

  it('refuses a deleted conversation before it checks the head', async () => {
    // Both are true at once here: the caller's head is stale *and* the
    // conversation is gone. Answering `stale-head` would send it back to try
    // again against something that no longer takes writes.
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    expect(await writer.appendMessage(send(undefined, 'stale and deleted'))).toStrictEqual({
      ok: false,
      reason: 'deleted',
    })
  })

  it('throws on the generic write path, which has no rejection to return', async () => {
    const writer = await open(driver())
    await writer.markDeleted({ ...CONTEXT, reason: 'retention' })

    await expect(writer.recordEvent('tool.call.expired', 1, {}, CONTEXT)).rejects.toThrow(
      ConversationDeletedError,
    )
  })

  it('answers a second mark rather than writing another one', async () => {
    // Two requests to delete the same thing are not a conflict, and the
    // second one still gets what it asked for.
    const store = driver()
    const writer = await open(store)
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    expect(await writer.markDeleted({ ...CONTEXT, reason: 'admin' })).toStrictEqual({
      ok: false,
      reason: 'deleted',
    })
    expect(await store.read(STREAM, 1, 100)).toHaveLength(1)
  })

  it('stays deleted when the conversation is opened again', async () => {
    // The flag is folded from the log like everything else, so a fresh
    // process reaches the same answer as the one that wrote the mark.
    const store = driver()
    const first = await open(store)
    await first.appendMessage(send(undefined, 'hello'))
    await first.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await first.close()

    const reopened = await open(store)
    expect(reopened.deleted).toBe(true)
    expect(await reopened.appendMessage(send(undefined, 'after'))).toStrictEqual({
      ok: false,
      reason: 'deleted',
    })
  })

  it('folds as deleted under a reason this build has never heard of', async () => {
    // Nothing in the payload says whether it happened — the type alone does
    // that — so a newer producer's reason, or no payload at all, must not read
    // as "not deleted".
    const store = driver()
    const writer = await open(store)
    await writer.recordEvent(
      CONVERSATION_DELETION_MARKED,
      99,
      { reason: 'court-order-from-a-future-build' },
      CONTEXT,
    )

    expect((await foldStream(store, STREAM)).deleted).toBe(true)
  })

  it('folds as deleted with an empty payload', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.recordEvent(CONVERSATION_DELETION_MARKED, 1, {}, CONTEXT)

    expect((await foldStream(store, STREAM)).deleted).toBe(true)
  })
})

describe('destroyMarkedConversation', () => {
  const register = [{ reader: 'audit' }]

  it('does nothing for a conversation that was never marked', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))

    expect(
      await destroyMarkedConversation({ driver: store, register, scope: SCOPE }),
    ).toStrictEqual({ destroyed: false, reason: 'not-marked' })
    expect(await store.read(STREAM, 1, 100)).toHaveLength(1)
  })

  it('waits for a registered reader that has not caught up', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const outcome = await destroyMarkedConversation({ driver: store, register, scope: SCOPE })

    expect(outcome.destroyed).toBe(false)
    expect(outcome).toMatchObject({ reason: 'readers-behind' })
    // Nothing removed while the gate is shut.
    expect(await store.read(STREAM, 1, 100)).toHaveLength(2)
  })

  it('destroys once every registered reader has folded to the end', async () => {
    const store = driver()
    const writer = await open(store)
    const first = await writer.appendMessage(send(undefined, 'hello'))
    const marked = await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    expect(first.ok && marked.ok).toBe(true)
    await store.saveCheckpoint('audit', STREAM, marked.ok ? marked.seq : 0)

    expect(
      await destroyMarkedConversation({ driver: store, register, scope: SCOPE }),
    ).toStrictEqual({ destroyed: true })
    expect(await store.read(STREAM, 1, 100)).toStrictEqual([])
    expect(await store.listStreams(SCOPE)).toStrictEqual([])
    expect(await store.listConversations({ tenantId: SCOPE.tenantId })).toStrictEqual([])
  })

  it('waits on a run stream nobody read, not just the conversation', async () => {
    // A conversation's tool calls live on its runs' streams, so folding the
    // conversation's own stream to the end proves nothing about the rest.
    const store = driver()
    const writer = await open(store)
    const runStream: StreamId = {
      scope: 'run',
      tenantId: SCOPE.tenantId,
      conversationId: SCOPE.conversationId,
      runId: runId('run_1'),
    }
    const run = await store.open(runStream)
    await run.handle.append([{ seq: 1, bytes: new TextEncoder().encode('a run event') }])
    const marked = await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await store.saveCheckpoint('audit', STREAM, marked.ok ? marked.seq : 0)

    const outcome = await destroyMarkedConversation({ driver: store, register, scope: SCOPE })
    expect(outcome).toMatchObject({ reason: 'readers-behind' })

    await store.saveCheckpoint('audit', runStream, 1)
    expect(
      await destroyMarkedConversation({ driver: store, register, scope: SCOPE }),
    ).toStrictEqual({ destroyed: true })
  })

  it('destroys with an empty register, which is why one has to be passed', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.markDeleted({ ...CONTEXT, reason: 'admin' })

    expect(
      await destroyMarkedConversation({ driver: store, register: [], scope: SCOPE }),
    ).toStrictEqual({ destroyed: true })
  })

  it('reports a destroyed conversation as not-marked when asked again', async () => {
    // A destroyed stream reads as empty, and an empty stream carries no mark.
    // Safe either way: there is nothing left to delete.
    const store = driver()
    const writer = await open(store)
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await destroyMarkedConversation({ driver: store, register: [], scope: SCOPE })

    expect(
      await destroyMarkedConversation({ driver: store, register: [], scope: SCOPE }),
    ).toStrictEqual({ destroyed: false, reason: 'not-marked' })
  })
})
