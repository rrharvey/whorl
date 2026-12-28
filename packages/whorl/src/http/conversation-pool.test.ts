import type { SecretHashKey } from '../conversation/index.js'
import { conversationId, principalId, tenantId, traceId } from '../events/index.js'
import { StaleEpochError, type ConversationScope, type StorageDriver } from '../log/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it } from 'vitest'
import { ConversationPool } from './conversation-pool.js'

const SECRET_HASH_KEY: SecretHashKey = { id: 'k1', key: new Uint8Array(32).fill(7) }
const SCOPE_A: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_a'),
}
const SCOPE_B: ConversationScope = {
  tenantId: tenantId('tenant_1'),
  conversationId: conversationId('conv_b'),
}

const opened: StorageDriver[] = []

function driver(): StorageDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return store
}

/**
 * Delegates everything to a real driver, with the two hooks these tests need:
 * a first `open` that fails, and every handle's `close` rejecting.
 */
function wrap(
  inner: StorageDriver,
  hooks: { readonly failFirstOpen?: boolean; readonly failClose?: boolean } = {},
): StorageDriver {
  let failNext = hooks.failFirstOpen === true
  return {
    async open(stream, options) {
      if (failNext) {
        failNext = false
        throw new Error('transient driver failure')
      }
      const openedStream = await inner.open(stream, options)
      if (hooks.failClose !== true) return openedStream
      return {
        tailSeq: openedStream.tailSeq,
        handle: {
          epoch: openedStream.handle.epoch,
          append: (records) => openedStream.handle.append(records),
          close: () => Promise.reject(new Error('close failed')),
        },
      }
    },
    read: (stream, fromSeq, limit) => inner.read(stream, fromSeq, limit),
    listStreams: (scope) => inner.listStreams(scope),
    listConversations: (query) => inner.listConversations(query),
    listTenants: () => inner.listTenants(),
    loadCheckpoint: (reader, stream) => inner.loadCheckpoint(reader, stream),
    saveCheckpoint: (reader, stream, seq) => inner.saveCheckpoint(reader, stream, seq),
    listCheckpoints: (stream) => inner.listCheckpoints(stream),
    putBlob: (scope, blob) => inner.putBlob(scope, blob),
    readBlob: (scope, uri) => inner.readBlob(scope, uri),
    destroyConversation: (scope, verified) => inner.destroyConversation(scope, verified),
    close: () => inner.close(),
  }
}

const COMMAND = {
  traceId: traceId('trace_1'),
  initiator: 'user' as const,
  principal: principalId('usr_1'),
  expectedHeadNodeId: undefined,
  role: 'user' as const,
  parts: [],
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

describe('ConversationPool', () => {
  it('opens a writer on first use', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const lease = await pool.lease(SCOPE_A)
    expect(lease.conversation.scope).toStrictEqual(SCOPE_A)
  })

  it('hands back the same writer on a repeat request for the same conversation', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const first = await pool.lease(SCOPE_A)
    const second = await pool.lease(SCOPE_A)
    expect(second.conversation).toBe(first.conversation)
  })

  it('opens independent writers for different conversations', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const a = await pool.lease(SCOPE_A)
    const b = await pool.lease(SCOPE_B)
    expect(a.conversation).not.toBe(b.conversation)
  })

  it('a cached writer never gets epoch-fenced by a second lease on its own conversation', async () => {
    // The bug this guards against: calling `openConversation` fresh per
    // request would fence the previous request's writer out on its very next
    // append. Two concurrent leases for the same conversation must resolve to
    // one writer, not two.
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const [a, b] = await Promise.all([pool.lease(SCOPE_A), pool.lease(SCOPE_A)])
    expect(a.conversation).toBe(b.conversation)

    const result = await a.conversation.appendMessage(COMMAND)
    expect(result.ok).toBe(true)
  })

  it('retries the open after a failed first attempt instead of caching the rejection', async () => {
    const pool = new ConversationPool(wrap(driver(), { failFirstOpen: true }), {
      secretHashKey: SECRET_HASH_KEY,
    })
    await expect(pool.lease(SCOPE_A)).rejects.toThrow('transient driver failure')

    const lease = await pool.lease(SCOPE_A)
    expect(lease.conversation.scope).toStrictEqual(SCOPE_A)
  })

  it('closeAll closes every opened writer and clears the pool', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    await pool.lease(SCOPE_A)
    await pool.lease(SCOPE_B)
    await expect(pool.closeAll()).resolves.toBeUndefined()
  })

  it('evict drops a fenced writer so the next lease opens a working one', async () => {
    // Two pools over one driver stand in for two host processes. The second
    // pool's open fences the first pool's writer.
    const store = driver()
    const poolA = new ConversationPool(store, { secretHashKey: SECRET_HASH_KEY })
    const poolB = new ConversationPool(store, { secretHashKey: SECRET_HASH_KEY })

    const fenced = await poolA.lease(SCOPE_A)
    await poolB.lease(SCOPE_A)

    await expect(fenced.conversation.appendMessage(COMMAND)).rejects.toThrow(StaleEpochError)
    // Without eviction, the pool would keep returning the dead writer forever.
    fenced.evict()
    const reopened = await poolA.lease(SCOPE_A)
    expect(reopened.conversation).not.toBe(fenced.conversation)
    const result = await reopened.conversation.appendMessage(COMMAND)
    expect(result.ok).toBe(true)
  })

  it('evicting a dead writer twice leaves its replacement alone', async () => {
    // Two requests can find the same writer dead. The second to say so must not
    // close the writer the first has already opened in its place.
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const one = await pool.lease(SCOPE_A)
    const two = await pool.lease(SCOPE_A)

    one.evict()
    const replacement = await pool.lease(SCOPE_A)
    two.evict()

    expect((await pool.lease(SCOPE_A)).conversation).toBe(replacement.conversation)
    const result = await replacement.conversation.appendMessage(COMMAND)
    expect(result.ok).toBe(true)
  })

  it('evict swallows what the dead writer throws on close', async () => {
    const pool = new ConversationPool(wrap(driver(), { failClose: true }), {
      secretHashKey: SECRET_HASH_KEY,
    })
    const lease = await pool.lease(SCOPE_A)
    // The background close rejects; nothing here may throw or leave an
    // unhandled rejection — vitest fails the test if one escapes.
    expect(() => lease.evict()).not.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
})

describe('closing writers nothing is using', () => {
  it('keeps a released writer through one sweep, and closes it after one it sat out', async () => {
    // The second chance in full: a sweep clears the used flag rather than
    // closing, and the writer only goes once a whole interval passes with
    // nobody taking it. Leasing it in the middle re-arms that, which is why the
    // close below takes two more sweeps and not one.
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const first = await pool.lease(SCOPE_A)
    first.release()

    await pool.closeIdle()
    const survived = await pool.lease(SCOPE_A)
    expect(survived.conversation).toBe(first.conversation)
    survived.release()

    await pool.closeIdle()
    await pool.closeIdle()
    const reopened = await pool.lease(SCOPE_A)
    expect(reopened.conversation).not.toBe(first.conversation)
  })

  it('leaves a leased writer alone however many sweeps run', async () => {
    // The whole reason leases exist: a run holds its writer across a turn, and
    // closing it underneath would fail that run's next append.
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const held = await pool.lease(SCOPE_A)

    await pool.closeIdle()
    await pool.closeIdle()
    await pool.closeIdle()

    const same = await pool.lease(SCOPE_A)
    expect(same.conversation).toBe(held.conversation)
    // Still usable, which is the fact the identity check stands in for.
    const result = await held.conversation.appendMessage(COMMAND)
    expect(result.ok).toBe(true)
  })

  it('gives a writer a fresh chance every time it is leased', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const first = await pool.lease(SCOPE_A)
    first.release()

    // A sweep, then a use, then a sweep: the use in the middle is what saves it.
    await pool.closeIdle()
    const used = await pool.lease(SCOPE_A)
    used.release()
    await pool.closeIdle()

    const still = await pool.lease(SCOPE_A)
    expect(still.conversation).toBe(first.conversation)
  })

  it('does not let a double release close a writer somebody still holds', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const one = await pool.lease(SCOPE_A)
    const two = await pool.lease(SCOPE_A)

    one.release()
    one.release()

    await pool.closeIdle()
    await pool.closeIdle()
    const same = await pool.lease(SCOPE_A)
    expect(same.conversation).toBe(two.conversation)
  })

  it('closes an idle writer even when its close fails', async () => {
    const pool = new ConversationPool(wrap(driver(), { failClose: true }), {
      secretHashKey: SECRET_HASH_KEY,
    })
    const first = await pool.lease(SCOPE_A)
    first.release()

    await pool.closeIdle()
    // One conversation's bad handle must not stop the sweep, and it must not
    // reject either — nothing above it would have anywhere to report that.
    await expect(pool.closeIdle()).resolves.toBeUndefined()

    const reopened = await pool.lease(SCOPE_A)
    expect(reopened.conversation).not.toBe(first.conversation)
  })

  it('sweeps a pool with nothing in it', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    await expect(pool.closeIdle()).resolves.toBeUndefined()
  })
})
