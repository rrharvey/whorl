import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type ContentPart,
  type NodeId,
} from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver, StreamId } from '@rrharvey/whorl-log'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppendMessageCommand, CommandContext } from './commands.js'
import type { SecretHashKey } from './content.js'
import { destroyMarkedConversation, findMarkedConversations } from './destroy.js'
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

/** An eraser over a made-up notes table, keyed by conversation id. */
function notesEraser(rows: Map<string, number>, failing = false) {
  const calls: string[] = []
  return {
    calls,
    eraser: {
      name: 'notes',
      erase: (scope: ConversationScope): Promise<number> => {
        calls.push(scope.conversationId)
        if (failing) return Promise.reject(new Error('notes store is offline'))
        const count = rows.get(scope.conversationId) ?? 0
        rows.delete(scope.conversationId)
        return Promise.resolve(count)
      },
    },
  }
}

describe('destroyMarkedConversation', () => {
  const register = [{ reader: 'audit' }]

  it('calls each eraser after the streams are gone, and reports what each removed', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))
    const marked = await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    await store.saveCheckpoint('audit', STREAM, marked.ok ? marked.seq : 0)
    const rows = new Map([[SCOPE.conversationId as string, 3]])
    const notes = notesEraser(rows)
    const broken = notesEraser(new Map(), true)

    const outcome = await destroyMarkedConversation({
      driver: store,
      register,
      scope: SCOPE,
      erasers: [{ ...broken.eraser, name: 'labels' }, notes.eraser],
    })
    expect(outcome).toStrictEqual({
      destroyed: true,
      erased: [
        { name: 'labels', error: 'notes store is offline' },
        { name: 'notes', removed: 3 },
      ],
    })
    expect(rows.size).toBe(0)

    // A second call finds the conversation gone and runs the erasers again, so
    // the one that failed gets another go.
    const again = await destroyMarkedConversation({
      driver: store,
      register,
      scope: SCOPE,
      erasers: [notes.eraser],
    })
    expect(again).toStrictEqual({
      destroyed: false,
      reason: 'not-marked',
      erased: [{ name: 'notes', removed: 0 }],
    })
  })

  it('never calls an eraser before the gate opens, or for a live conversation', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))
    const notes = notesEraser(new Map([[SCOPE.conversationId as string, 1]]))

    expect(
      await destroyMarkedConversation({
        driver: store,
        register,
        scope: SCOPE,
        erasers: [notes.eraser],
      }),
    ).toStrictEqual({ destroyed: false, reason: 'not-marked' })

    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    const waiting = await destroyMarkedConversation({
      driver: store,
      register,
      scope: SCOPE,
      erasers: [notes.eraser],
    })
    expect(waiting).toMatchObject({ reason: 'readers-behind' })
    expect(notes.calls).toEqual([])
  })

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

  describe('the deadline on how long a deletion may wait', () => {
    // The writer stamps every event with this, so it is when the mark landed.
    const MARKED_AT = 1_700_000_000_000
    const HOUR = 3_600_000

    async function markedWithReaderBehind(): Promise<{
      store: StorageDriver
      markedSeq: number
    }> {
      const store = driver()
      const writer = await open(store)
      await writer.appendMessage(send(undefined, 'hello'))
      const marked = await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
      return { store, markedSeq: marked.ok ? marked.seq : 0 }
    }

    it('says only "behind" when no deadline was given, however long it has waited', async () => {
      const { store } = await markedWithReaderBehind()

      const outcome = await destroyMarkedConversation({
        driver: store,
        register,
        scope: SCOPE,
        now: () => MARKED_AT + HOUR * 24 * 365,
      })

      expect(outcome).toMatchObject({ destroyed: false, reason: 'readers-behind' })
    })

    it('says only "behind" while the deadline has not passed', async () => {
      const { store } = await markedWithReaderBehind()

      const outcome = await destroyMarkedConversation({
        driver: store,
        register,
        scope: SCOPE,
        overdueAfterMs: HOUR,
        now: () => MARKED_AT + HOUR - 1,
      })

      expect(outcome).toMatchObject({ destroyed: false, reason: 'readers-behind' })
    })

    it('is not overdue at exactly the deadline, which is the allowance not yet spent', async () => {
      const { store } = await markedWithReaderBehind()

      const outcome = await destroyMarkedConversation({
        driver: store,
        register,
        scope: SCOPE,
        overdueAfterMs: HOUR,
        now: () => MARKED_AT + HOUR,
      })

      expect(outcome).toMatchObject({ destroyed: false, reason: 'readers-behind' })
    })

    it('says "overdue" past the deadline, and still names who to remove', async () => {
      const { store } = await markedWithReaderBehind()

      const outcome = await destroyMarkedConversation({
        driver: store,
        register,
        scope: SCOPE,
        overdueAfterMs: HOUR,
        now: () => MARKED_AT + HOUR * 3,
      })

      expect(outcome).toMatchObject({
        destroyed: false,
        reason: 'readers-overdue',
        markedAt: MARKED_AT,
        waitedMs: HOUR * 3,
      })
      // The point of reporting it: the host has to know which registration to
      // edit, and that is the only way a deletion past a dead reader proceeds.
      expect(outcome).toMatchObject({ behind: [{ reader: 'audit' }] })
      // Overdue changes what it is called and nothing else.
      expect(await store.read(STREAM, 1, 100)).toHaveLength(2)
    })

    it('destroys once the reader catches up, however far past the deadline', async () => {
      const { store, markedSeq } = await markedWithReaderBehind()
      await store.saveCheckpoint('audit', STREAM, markedSeq)

      expect(
        await destroyMarkedConversation({
          driver: store,
          register,
          scope: SCOPE,
          overdueAfterMs: HOUR,
          now: () => MARKED_AT + HOUR * 1000,
        }),
      ).toStrictEqual({ destroyed: true })
      expect(await store.read(STREAM, 1, 100)).toStrictEqual([])
    })

    it('reports an unmarked conversation as not-marked, never as overdue', async () => {
      const store = driver()
      const writer = await open(store)
      await writer.appendMessage(send(undefined, 'hello'))

      // No mark means no clock to be overdue against, and the check for one
      // comes first.
      expect(
        await destroyMarkedConversation({
          driver: store,
          register,
          scope: SCOPE,
          overdueAfterMs: 0,
          now: () => MARKED_AT + HOUR * 1000,
        }),
      ).toStrictEqual({ destroyed: false, reason: 'not-marked' })
    })

    it('folds the mark time off the envelope, beside the flag', async () => {
      const { store } = await markedWithReaderBehind()

      const tree = await foldStream(store, STREAM)

      expect(tree.deleted).toBe(true)
      expect(tree.deletedAt).toBe(MARKED_AT)
    })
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

describe('finding conversations somebody deleted and left', () => {
  const TENANT = SCOPE.tenantId

  /** Opens a second, third, … conversation in the same tenant, on its own clock. */
  const openOther = (store: StorageDriver, name: string, at: number): Promise<ConversationWriter> =>
    openConversation(
      store,
      { tenantId: TENANT, conversationId: conversationId(name) },
      { now: () => at, secretHashKey: SECRET_HASH_KEY },
    )

  it('finds nothing in a tenant where nothing was deleted', async () => {
    const store = driver()
    const writer = await open(store)
    await writer.appendMessage(send(undefined, 'hello'))

    expect(await findMarkedConversations({ driver: store, tenantId: TENANT })).toStrictEqual([])
  })

  it('finds a mark nobody kept a note of, and says how long it has waited', async () => {
    const store = driver()
    const writer = await openOther(store, 'conv_a', 1_000)
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })

    expect(
      await findMarkedConversations({ driver: store, tenantId: TENANT, now: () => 5_000 }),
    ).toStrictEqual([
      {
        scope: { tenantId: TENANT, conversationId: conversationId('conv_a') },
        markedAt: 1_000,
        waitedMs: 4_000,
      },
    ])
  })

  it('leaves out the live conversations around it', async () => {
    const store = driver()
    const alive = await openOther(store, 'conv_a', 1_000)
    await alive.appendMessage(send(undefined, 'still talking'))
    const dead = await openOther(store, 'conv_b', 1_000)
    await dead.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const found = await findMarkedConversations({ driver: store, tenantId: TENANT })
    expect(found.map((one) => one.scope.conversationId)).toStrictEqual(['conv_b'])
  })

  it('puts the longest wait first', async () => {
    const store = driver()
    const recent = await openOther(store, 'conv_a', 9_000)
    await recent.markDeleted({ ...CONTEXT, reason: 'user-request' })
    const old = await openOther(store, 'conv_b', 1_000)
    await old.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const found = await findMarkedConversations({ driver: store, tenantId: TENANT })
    // Id order would have given the other one, so this is the wait talking.
    expect(found.map((one) => one.scope.conversationId)).toStrictEqual(['conv_b', 'conv_a'])
  })

  it('carries the cursor across pages instead of stopping at the first', async () => {
    // The failure this exists to prevent. A frozen conversation stops being
    // recently active, so a recency listing sinks it out of reach exactly as
    // the wait gets long enough to matter — and a walk that never advanced its
    // cursor would report only what fits on one page.
    //
    // Every conversation is marked, so a walk that stopped early, or that
    // re-read page one forever, gives a different answer than one that reached
    // the end. One conversation per page, and three of them.
    const store = driver()
    const names = ['conv_a', 'conv_b', 'conv_c']
    for (const [index, name] of names.entries()) {
      // Sequential: each writer opens its own stream, and the clock is per
      // conversation so the marks sort by name.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const writer = await openOther(store, name, 1_000 + index)
      // oxlint-disable-next-line eslint/no-await-in-loop
      await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    }

    const found = await findMarkedConversations({ driver: store, tenantId: TENANT, pageSize: 1 })
    expect(found.map((one) => one.scope.conversationId)).toStrictEqual(names)
  })

  it('leaves an unmarked conversation out from a page of its own', async () => {
    const store = driver()
    const alive = await openOther(store, 'conv_a', 1_000)
    await alive.appendMessage(send(undefined, 'still talking'))
    const dead = await openOther(store, 'conv_b', 1_000)
    await dead.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const found = await findMarkedConversations({ driver: store, tenantId: TENANT, pageSize: 1 })
    expect(found.map((one) => one.scope.conversationId)).toStrictEqual(['conv_b'])
  })

  it('stops naming one once it is destroyed', async () => {
    const store = driver()
    const writer = await openOther(store, 'conv_a', 1_000)
    await writer.markDeleted({ ...CONTEXT, reason: 'user-request' })
    const scope = { tenantId: TENANT, conversationId: conversationId('conv_a') }

    expect(await findMarkedConversations({ driver: store, tenantId: TENANT })).toHaveLength(1)
    await destroyMarkedConversation({ driver: store, register: [], scope })
    expect(await findMarkedConversations({ driver: store, tenantId: TENANT })).toStrictEqual([])
  })

  it('leaves another tenant’s deletions alone', async () => {
    const store = driver()
    const mine = await openOther(store, 'conv_a', 1_000)
    await mine.markDeleted({ ...CONTEXT, reason: 'user-request' })
    const theirs = await openConversation(
      store,
      { tenantId: tenantId('globex'), conversationId: conversationId('conv_a') },
      { now: () => 1_000, secretHashKey: SECRET_HASH_KEY },
    )
    await theirs.markDeleted({ ...CONTEXT, reason: 'user-request' })

    const found = await findMarkedConversations({ driver: store, tenantId: TENANT })
    expect(found.map((one) => one.scope.tenantId)).toStrictEqual([TENANT])
  })
})
