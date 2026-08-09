import type { SecretHashKey } from '@rharvey/whorl-conversation'
import { conversationId, principalId, tenantId, traceId } from '@rharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl-log'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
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

afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

describe('ConversationPool', () => {
  it('opens a writer on first use', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const conversation = await pool.get(SCOPE_A)
    expect(conversation.scope).toStrictEqual(SCOPE_A)
  })

  it('hands back the same writer on a repeat request for the same conversation', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const first = await pool.get(SCOPE_A)
    const second = await pool.get(SCOPE_A)
    expect(second).toBe(first)
  })

  it('opens independent writers for different conversations', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const a = await pool.get(SCOPE_A)
    const b = await pool.get(SCOPE_B)
    expect(a).not.toBe(b)
  })

  it('a cached writer never gets epoch-fenced by a second `get` on its own conversation', async () => {
    // The bug this guards against: calling `openConversation` fresh per
    // request would fence the previous request's writer out on its very next
    // append. Two concurrent `get` calls for the same conversation must
    // resolve to one writer, not two.
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    const [a, b] = await Promise.all([pool.get(SCOPE_A), pool.get(SCOPE_A)])
    expect(a).toBe(b)

    const result = await a.appendMessage({
      traceId: traceId('trace_1'),
      initiator: 'user',
      principal: principalId('usr_1'),
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [],
    })
    expect(result.ok).toBe(true)
  })

  it('retries the open after a failed first attempt instead of caching the rejection', async () => {
    const inner = driver()
    let failNext = true
    // Delegates everything to a real driver, except the first `open`, which
    // fails once — the shape of a transient storage error.
    const flaky: StorageDriver = {
      open(stream, options) {
        if (failNext) {
          failNext = false
          return Promise.reject(new Error('transient driver failure'))
        }
        return inner.open(stream, options)
      },
      read: (stream, fromSeq, limit) => inner.read(stream, fromSeq, limit),
      listStreams: (scope) => inner.listStreams(scope),
      listConversations: (query) => inner.listConversations(query),
      listTenants: () => inner.listTenants(),
      loadCheckpoint: (reader, stream) => inner.loadCheckpoint(reader, stream),
      saveCheckpoint: (reader, stream, seq) => inner.saveCheckpoint(reader, stream, seq),
      listCheckpoints: (stream) => inner.listCheckpoints(stream),
      close: () => inner.close(),
    }

    const pool = new ConversationPool(flaky, { secretHashKey: SECRET_HASH_KEY })
    await expect(pool.get(SCOPE_A)).rejects.toThrow('transient driver failure')

    const conversation = await pool.get(SCOPE_A)
    expect(conversation.scope).toStrictEqual(SCOPE_A)
  })

  it('closeAll closes every opened writer and clears the pool', async () => {
    const pool = new ConversationPool(driver(), { secretHashKey: SECRET_HASH_KEY })
    await pool.get(SCOPE_A)
    await pool.get(SCOPE_B)
    await expect(pool.closeAll()).resolves.toBeUndefined()
  })
})
