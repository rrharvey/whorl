import {
  conversationId,
  principalId,
  tenantId,
  traceId,
  type ConversationScopedEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { LocalLogNotifier, StreamHub, type StorageDriver, type StreamId } from '../log/index.js'
import { openWriter } from '../log/writer.js'
import { SqliteDriver } from '../sqlite/index.js'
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
const hubs: StreamHub[] = []
const notifier = new LocalLogNotifier()

function driver(): StorageDriver {
  const store = new SqliteDriver({ path: ':memory:' })
  opened.push(store)
  return store
}

function hubFor(store: StorageDriver, pollIntervalMs = 15): StreamHub {
  const hub = new StreamHub(store, { notifier, pollIntervalMs })
  hubs.push(hub)
  return hub
}

afterEach(async () => {
  await Promise.all(hubs.splice(0).map((hub) => hub.close()))
  await Promise.all(opened.splice(0).map((store) => store.close()))
})

/** Appends `count` events, flushed and durable before returning. The writer pokes the shared notifier. */
async function seed(store: StorageDriver, count: number): Promise<void> {
  const writer = await openWriter(store, STREAM, { notifier })
  let lastSeq = 0
  for (let i = 0; i < count; i += 1) {
    lastSeq = writer.append((seq) => encodeEvent(testEvent(seq)))
  }
  await writer.flushThrough(lastSeq)
  await writer.close()
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    // Polling on purpose: the condition flips from tail callbacks.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('tailStream', () => {
  it('delivers already-durable events during catch-up, in order', async () => {
    const store = driver()
    await seed(store, 3)

    const seen: number[] = []
    const controller = new AbortController()
    const done = tailStream(hubFor(store), STREAM, 1, (event) => seen.push(event.seq), {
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
    const done = tailStream(hubFor(store), STREAM, 1, (event) => seen.push(event.seq), {
      signal: controller.signal,
    })

    await waitFor(() => seen.length === 1)
    // `seed` opens a fresh writer each call, but `openWriter` reads the
    // driver's real tail on open, so this continues at seq 2, not seq 1.
    // Its flush pokes the notifier, which is what wakes the shared tail.
    await seed(store, 1)

    await waitFor(() => seen.length === 2)
    controller.abort()
    await done

    expect(seen).toStrictEqual([1, 2])
  })

  it('respects fromSeq — skips events before it', async () => {
    const store = driver()
    await seed(store, 3)

    const seen: number[] = []
    const controller = new AbortController()
    await tailStream(hubFor(store), STREAM, 3, (event) => seen.push(event.seq), {
      signal: controller.signal,
      onCaughtUp: () => controller.abort(),
    })

    expect(seen).toStrictEqual([3])
  })

  it('calls onCaughtUp exactly once, after this subscriber catches up', async () => {
    const store = driver()
    await seed(store, 2)

    let caughtUpCount = 0
    const controller = new AbortController()
    await tailStream(hubFor(store), STREAM, 1, () => {}, {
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
    // Long backstop — if abort didn't cut the wait short, this test would drag.
    const done = tailStream(hubFor(store, 1000), STREAM, 1, () => {}, {
      signal: controller.signal,
      onCaughtUp: () => controller.abort(),
    })

    await done
    // Resolved well under the poll interval: abort interrupted the wait.
    expect(Date.now() - startedAt).toBeLessThan(500)
  })
})
