import {
  conversationId,
  encodeEvent,
  eventId,
  principalId,
  tenantId,
  traceId,
  type ConversationScopedEvent,
} from '@rharvey/whorl-events'
import { openWriter, type StorageDriver, type StreamId } from '@rharvey/whorl-log'
import { SqliteDriver } from '@rharvey/whorl-sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { tailStream } from './tail.js'

const CONVERSATION_ID = conversationId('conv_1')
const TENANT_ID = tenantId('tenant_1')
const TRACE_ID = traceId('trace_1')
const PRINCIPAL = principalId('usr_1')

const STREAM: StreamId = {
  scope: 'conversation',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
}

function testEvent(seq: number): ConversationScopedEvent {
  return {
    id: eventId(`evt_${seq}`),
    type: 'test.event',
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: TRACE_ID,
    tenantId: TENANT_ID,
    initiator: 'user',
    principal: PRINCIPAL,
    durability: 'durable',
    payload: { n: seq },
  }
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

/** Appends `count` events starting at seq 1, flushed and durable before returning. */
async function seed(store: StorageDriver, count: number): Promise<void> {
  const writer = await openWriter(store, STREAM)
  let lastSeq = 0
  for (let i = 0; i < count; i += 1) {
    lastSeq = writer.append((seq) => encodeEvent(testEvent(seq)))
  }
  await writer.flushThrough(lastSeq)
  await writer.close()
}

describe('tailStream', () => {
  it('delivers already-durable events during catch-up, in order', async () => {
    const store = driver()
    await seed(store, 3)

    const seen: number[] = []
    const controller = new AbortController()
    const done = tailStream(store, STREAM, 1, (event) => seen.push(event.seq), {
      pollIntervalMs: 5,
      signal: controller.signal,
      onCaughtUp: () => controller.abort(),
    })

    await done
    expect(seen).toStrictEqual([1, 2, 3])
  })

  it('picks up an event appended after the tail is already live', async () => {
    const store = driver()
    await seed(store, 1)

    const seen: number[] = []
    const controller = new AbortController()
    const done = tailStream(store, STREAM, 1, (event) => seen.push(event.seq), {
      pollIntervalMs: 5,
      signal: controller.signal,
    })

    // Give the tail a moment to catch up and start polling, then append live.
    // `seed` opens a fresh writer each call, but `openWriter` reads the
    // driver's real tail on open, so this continues at seq 2, not seq 1.
    await new Promise((resolve) => setTimeout(resolve, 20))
    await seed(store, 1)

    await new Promise((resolve) => setTimeout(resolve, 60))
    controller.abort()
    await done

    expect(seen).toStrictEqual([1, 2])
  })

  it('respects fromSeq — skips events before it', async () => {
    const store = driver()
    await seed(store, 3)

    const seen: number[] = []
    const controller = new AbortController()
    await tailStream(store, STREAM, 3, (event) => seen.push(event.seq), {
      pollIntervalMs: 5,
      signal: controller.signal,
      onCaughtUp: () => controller.abort(),
    })

    expect(seen).toStrictEqual([3])
  })

  it('calls onCaughtUp exactly once, after the initial short batch', async () => {
    const store = driver()
    await seed(store, 2)

    let caughtUpCount = 0
    const controller = new AbortController()
    await tailStream(store, STREAM, 1, () => {}, {
      pollIntervalMs: 5,
      signal: controller.signal,
      onCaughtUp: () => {
        caughtUpCount += 1
        controller.abort()
      },
    })

    expect(caughtUpCount).toBe(1)
  })

  it('stops promptly when the signal aborts', async () => {
    const store = driver()
    await seed(store, 1)

    const controller = new AbortController()
    const startedAt = Date.now()
    const done = tailStream(store, STREAM, 1, () => {}, {
      pollIntervalMs: 1000, // long — if abort didn't interrupt the delay, this test would hang
      signal: controller.signal,
      onCaughtUp: () => controller.abort(),
    })

    await done
    // Resolved well under the 1000ms poll interval — abort interrupted the wait rather than outlasting it.
    expect(Date.now() - startedAt).toBeLessThan(500)
  })
})
