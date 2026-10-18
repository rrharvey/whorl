import { conversationId, runId, tenantId } from '@rrharvey/whorl-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Checkpoint,
  ConversationQuery,
  LogRecord,
  OpenOptions,
  OpenedStream,
  StorageDriver,
} from './driver.js'
import { StreamHub, type StreamEndReason } from './hub.js'
import { LocalLogNotifier } from './notifier.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'

const STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

const OTHER_STREAM: StreamId = { ...STREAM, runId: runId('run_2') }

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

interface PendingRead {
  readonly key: string
  readonly fromSeq: number
  readonly limit: number
  readonly resolve: (records: readonly LogRecord[]) => void
  readonly reject: (error: unknown) => void
}

/**
 * A driver whose reads the test controls. With `auto` on, reads serve straight
 * from memory; with it off, each read parks in `pendingReads` until the test
 * releases it — which is how the join-race interleavings are pinned down.
 */
class FakeDriver implements StorageDriver {
  readonly #records = new Map<string, LogRecord[]>()
  readonly pendingReads: PendingRead[] = []
  auto = true
  /** Errors served to the next reads, in order, before any data. */
  readonly failures: unknown[] = []
  readonly readsByKey = new Map<string, number>()
  watch?: (
    stream: StreamId,
    onAppend: (tailSeq: number) => void,
    signal: AbortSignal,
  ) => Promise<void>

  append(stream: StreamId, count: number): void {
    const key = streamKey(stream)
    const records = this.#records.get(key) ?? []
    for (let i = 0; i < count; i += 1) {
      records.push({ seq: records.length + 1, bytes: encode(`r${records.length + 1}`) })
    }
    this.#records.set(key, records)
  }

  reads(stream: StreamId = STREAM): number {
    return this.readsByKey.get(streamKey(stream)) ?? 0
  }

  /** Answers the oldest pending read from what the log holds right now. */
  release(): void {
    const pending = this.pendingReads.shift()
    if (pending === undefined) throw new Error('no pending read to release')
    pending.resolve(this.#serve(pending.key, pending.fromSeq, pending.limit))
  }

  #serve(key: string, fromSeq: number, limit: number): LogRecord[] {
    return (this.#records.get(key) ?? []).filter((r) => r.seq >= fromSeq).slice(0, limit)
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    const key = streamKey(stream)
    this.readsByKey.set(key, (this.readsByKey.get(key) ?? 0) + 1)
    const failure = this.failures.shift()
    if (failure !== undefined) return Promise.reject(failure)
    if (this.auto) return Promise.resolve(this.#serve(key, fromSeq, limit))
    return new Promise((resolve, reject) => {
      this.pendingReads.push({ key, fromSeq, limit, resolve, reject })
    })
  }

  // The hub never opens, lists, or checkpoints; these exist to satisfy the type.
  open(_stream: StreamId, _options?: OpenOptions): Promise<OpenedStream> {
    return Promise.reject(new Error('not used by the hub'))
  }
  listStreams(_scope: ConversationScope): Promise<readonly StreamId[]> {
    return Promise.resolve([])
  }
  listConversations(_query: ConversationQuery): Promise<readonly []> {
    return Promise.resolve([])
  }
  listTenants(): Promise<readonly []> {
    return Promise.resolve([])
  }
  loadCheckpoint(_reader: string, _stream: StreamId): Promise<number> {
    return Promise.resolve(0)
  }
  saveCheckpoint(_reader: string, _stream: StreamId, _seq: number): Promise<void> {
    return Promise.resolve()
  }
  listCheckpoints(_stream: StreamId): Promise<readonly Checkpoint[]> {
    return Promise.resolve([])
  }
  putBlob(): Promise<string> {
    return Promise.reject(new Error('this fake stores no blobs'))
  }
  readBlob(): Promise<undefined> {
    return Promise.resolve(undefined)
  }
  destroyConversation(): Promise<void> {
    // These tests are about the hub's read loop. Destruction is qualified by
    // `@rrharvey/whorl-conformance`.
    return Promise.resolve()
  }

  close(): Promise<void> {
    return Promise.resolve()
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true')
    // Polling on purpose: the condition flips from hub callbacks.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Collects everything a subscriber sees, for asserting order and counts. */
class Recorder {
  readonly seqs: number[] = []
  caughtUp = 0
  readonly ends: StreamEndReason[] = []
  /** Seq count at the moment caught-up fired, to order the two against each other. */
  seqsAtCaughtUp = -1

  subscribe(hub: StreamHub, stream: StreamId, fromSeq: number): { close(): void } {
    return hub.subscribe(stream, {
      fromSeq,
      onRecords: (records) => {
        this.seqs.push(...records.map((r) => r.seq))
      },
      onCaughtUp: () => {
        this.caughtUp += 1
        this.seqsAtCaughtUp = this.seqs.length
      },
      onEnd: (reason) => {
        this.ends.push(reason)
      },
    })
  }
}

const contiguous = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('the join race', () => {
  it('hands a late joiner history and live records with no gap, dup, or reorder', async () => {
    const driver = new FakeDriver()
    driver.auto = false
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    // A joins first; the shared loop's first read parks.
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await waitFor(() => driver.pendingReads.length === 1)

    // Records 1..3 land and the parked read answers with them.
    driver.append(STREAM, 3)
    driver.release()
    await waitFor(() => a.seqs.length === 3)

    // More records arrive; the loop wakes and its next read parks.
    driver.append(STREAM, 3)
    notifier.notify(STREAM, 6)
    await waitFor(() => driver.pendingReads.length === 1)

    // B joins mid-flight wanting seq 2 on, so B must page 2..3 itself while
    // the hub broadcasts 4..6 into B's buffer.
    const b = new Recorder()
    b.subscribe(hub, STREAM, 2)
    await waitFor(() => driver.pendingReads.length === 2)

    // The loop's read resolves first: 4..6 goes out live, into B's buffer.
    driver.release()
    await waitFor(() => a.seqs.length === 6)

    // One more record keeps the loop busy while B finishes catching up.
    driver.append(STREAM, 1)
    notifier.notify(STREAM, 7)
    await waitFor(() => driver.pendingReads.length === 2)

    // Now B's catch-up read resolves. B must come out contiguous from 2.
    driver.release()
    await waitFor(() => b.caughtUp === 1)
    expect(b.seqs).toStrictEqual(contiguous(2, 6))
    expect(b.seqsAtCaughtUp).toBe(b.seqs.length)

    // The loop's parked read hands 7 to both.
    driver.release()
    await waitFor(() => b.seqs.length === 6 && a.seqs.length === 7)
    expect(b.seqs).toStrictEqual(contiguous(2, 7))
    expect(a.seqs).toStrictEqual(contiguous(1, 7))
    expect(b.caughtUp).toBe(1)

    await hub.close()
  })

  it('drops broadcasts below a fromSeq that is ahead of the hub', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    // The first subscriber pins the entry at seq 100.
    driver.append(STREAM, 100)
    const a = new Recorder()
    a.subscribe(hub, STREAM, 101)
    await waitFor(() => a.caughtUp === 1)

    // B wants only 200 on, which is ahead of everything the hub has seen.
    const b = new Recorder()
    b.subscribe(hub, STREAM, 200)

    driver.append(STREAM, 150)
    notifier.notify(STREAM, 250)
    await waitFor(() => b.seqs.length === 51 && a.seqs.length === 150)

    expect(a.seqs).toStrictEqual(contiguous(101, 250))
    // Everything below 200 was silently dropped for B, nothing above it.
    expect(b.seqs).toStrictEqual(contiguous(200, 250))

    await hub.close()
  })
})

describe('refcounting and eviction', () => {
  it('runs one read sequence however many subscribers watch', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    driver.append(STREAM, 3)
    const a = new Recorder()
    const b = new Recorder()
    a.subscribe(hub, STREAM, 1)
    b.subscribe(hub, STREAM, 1)
    await waitFor(() => a.seqs.length === 3 && b.seqs.length === 3)

    driver.append(STREAM, 1)
    notifier.notify(STREAM, 4)
    await waitFor(() => a.seqs.length === 4 && b.seqs.length === 4)

    // One initial read plus one wake read — not doubled per subscriber.
    expect(driver.reads()).toBe(2)

    await hub.close()
  })

  it('keeps the loop while one subscriber remains, stops it after the last', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const a = new Recorder()
    const b = new Recorder()
    const subA = a.subscribe(hub, STREAM, 1)
    const subB = b.subscribe(hub, STREAM, 1)
    await waitFor(() => driver.reads() >= 1)

    subA.close()
    driver.append(STREAM, 1)
    notifier.notify(STREAM, 1)
    await waitFor(() => b.seqs.length === 1)
    // The survivor still hears; the closed one heard nothing.
    expect(a.seqs).toStrictEqual([])

    subB.close()
    const readsAtEviction = driver.reads()
    driver.append(STREAM, 1)
    notifier.notify(STREAM, 2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The entry is gone, so a poke reaches nothing and no read happens.
    expect(driver.reads()).toBe(readsAtEviction)

    await hub.close()
  })

  it('builds a fresh entry when a stream is watched again after eviction', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const a = new Recorder()
    a.subscribe(hub, STREAM, 1).close()

    driver.append(STREAM, 2)
    const b = new Recorder()
    b.subscribe(hub, STREAM, 1)
    await waitFor(() => b.seqs.length === 2)
    expect(b.seqs).toStrictEqual([1, 2])

    await hub.close()
  })

  it('keeps two streams on independent tails', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const a = new Recorder()
    const b = new Recorder()
    a.subscribe(hub, STREAM, 1)
    b.subscribe(hub, OTHER_STREAM, 1)
    await waitFor(() => driver.reads(STREAM) >= 1 && driver.reads(OTHER_STREAM) >= 1)
    const otherReads = driver.reads(OTHER_STREAM)

    driver.append(STREAM, 1)
    notifier.notify(STREAM, 1)
    await waitFor(() => a.seqs.length === 1)

    // The poke for one stream never made the other stream's tail read.
    expect(b.seqs).toStrictEqual([])
    expect(driver.reads(OTHER_STREAM)).toBe(otherReads)

    await hub.close()
  })
})

describe('caught-up', () => {
  it('waits for a deep catch-up to finish, even on an idle hub', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver)

    // Pin the entry at 10,000 while the log actually holds that much.
    driver.append(STREAM, 10_000)
    const pinner = new Recorder()
    pinner.subscribe(hub, STREAM, 10_001)
    await waitFor(() => pinner.caughtUp === 1)

    // A joiner from 1 must page all of it before its own caught-up.
    const b = new Recorder()
    b.subscribe(hub, STREAM, 1)
    await waitFor(() => b.caughtUp === 1)
    expect(b.seqsAtCaughtUp).toBe(10_000)
    expect(b.seqs).toStrictEqual(contiguous(1, 10_000))

    await hub.close()
  })

  it('fires at once for a subscriber starting exactly at the tail', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver)

    driver.append(STREAM, 4)
    const pinner = new Recorder()
    pinner.subscribe(hub, STREAM, 5)
    await waitFor(() => pinner.caughtUp === 1)
    const readsBefore = driver.reads()

    const b = new Recorder()
    b.subscribe(hub, STREAM, 5)
    // No new read was needed: the entry already knew it stood at the end.
    expect(b.caughtUp).toBe(1)
    expect(driver.reads()).toBe(readsBefore)

    await hub.close()
  })

  it('still fires when catch-up runs out before its target, instead of hanging', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver)

    // The entry believes the stream reaches 50; the log only holds 20.
    driver.append(STREAM, 20)
    const pinner = new Recorder()
    pinner.subscribe(hub, STREAM, 51)
    await waitFor(() => pinner.caughtUp === 1)

    const b = new Recorder()
    b.subscribe(hub, STREAM, 1)
    await waitFor(() => b.caughtUp === 1)
    // It delivered what exists and skipped the hole.
    expect(b.seqs).toStrictEqual(contiguous(1, 20))

    await hub.close()
  })
})

describe('blast radius', () => {
  it('rides out reads that fail and then recover, disconnecting nobody', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver, { retryBaseMs: 1 })

    driver.append(STREAM, 2)
    driver.failures.push(new Error('blip'), new Error('blip'), new Error('blip'), new Error('blip'))
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)

    await waitFor(() => a.seqs.length === 2)
    expect(a.ends).toStrictEqual([])

    await hub.close()
  })

  it('drops every subscriber after persistent failure, and a retry starts fresh', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver, { retryBaseMs: 1 })

    const blip = new Error('storage down')
    driver.failures.push(blip, blip, blip, blip, blip)
    const a = new Recorder()
    const b = new Recorder()
    a.subscribe(hub, STREAM, 1)
    b.subscribe(hub, STREAM, 1)

    await waitFor(() => a.ends.length === 1 && b.ends.length === 1)
    expect(a.ends[0]).toStrictEqual({ kind: 'failed', error: blip })
    expect(b.ends[0]).toStrictEqual({ kind: 'failed', error: blip })

    // The failure was not sticky: a new subscription builds a working entry.
    driver.append(STREAM, 1)
    const c = new Recorder()
    c.subscribe(hub, STREAM, 1)
    await waitFor(() => c.seqs.length === 1)

    await hub.close()
  })

  it('detaches a subscriber whose sink throws, leaving its sibling running', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const broken: StreamEndReason[] = []
    hub.subscribe(STREAM, {
      fromSeq: 1,
      onRecords: () => {
        throw new Error('socket died')
      },
      onEnd: (reason) => {
        broken.push(reason)
      },
    })
    const b = new Recorder()
    b.subscribe(hub, STREAM, 1)

    driver.append(STREAM, 2)
    notifier.notify(STREAM, 2)
    await waitFor(() => b.seqs.length === 2 && broken.length === 1)
    expect(broken[0]?.kind).toBe('failed')

    // The sibling keeps receiving after the broken one is gone.
    driver.append(STREAM, 1)
    notifier.notify(STREAM, 3)
    await waitFor(() => b.seqs.length === 3)

    await hub.close()
  })
})

describe('wake sources', () => {
  it('collapses pokes arriving mid-read into one extra read', async () => {
    const driver = new FakeDriver()
    driver.auto = false
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await waitFor(() => driver.pendingReads.length === 1)

    driver.append(STREAM, 1)
    for (let i = 0; i < 10; i += 1) notifier.notify(STREAM, 1)
    driver.release()
    await waitFor(() => a.seqs.length === 1)

    // The ten pokes woke exactly one follow-up read.
    await waitFor(() => driver.pendingReads.length === 1)
    driver.release()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(driver.reads()).toBe(2)

    await hub.close()
  })

  it('reads on a driver.watch hint past the tail, and ignores one at or below it', async () => {
    const driver = new FakeDriver()
    const hints = new Map<string, (tailSeq: number) => void>()
    driver.watch = (stream, onAppend, signal) =>
      new Promise((resolve) => {
        hints.set(streamKey(stream), onAppend)
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    const hub = new StreamHub(driver)

    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await waitFor(() => driver.reads() === 1)

    // A hint that says nothing new triggers nothing.
    hints.get(streamKey(STREAM))?.(0)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(driver.reads()).toBe(1)

    driver.append(STREAM, 1)
    hints.get(streamKey(STREAM))?.(1)
    await waitFor(() => a.seqs.length === 1)

    await hub.close()
  })

  it('survives a driver.watch that rejects, and still delivers', async () => {
    const driver = new FakeDriver()
    driver.watch = () => Promise.reject(new Error('watch broke'))
    const notifier = new LocalLogNotifier()
    const hub = new StreamHub(driver, { notifier })

    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    driver.append(STREAM, 1)
    notifier.notify(STREAM, 1)
    await waitFor(() => a.seqs.length === 1)
    expect(a.seqs).toStrictEqual([1])

    await hub.close()
  })
})

describe('shutdown', () => {
  it('ends a subscriber whose catch-up read is in flight with closed, not failed', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver)

    driver.append(STREAM, 10)
    const pinner = new Recorder()
    pinner.subscribe(hub, STREAM, 11)
    await waitFor(() => pinner.caughtUp === 1)

    // B's catch-up read parks; nothing will release it until after close.
    driver.auto = false
    const b = new Recorder()
    b.subscribe(hub, STREAM, 1)
    await waitFor(() => driver.pendingReads.length === 1)

    let closed = false
    const closing = (async () => {
      await hub.close()
      closed = true
    })()
    await new Promise((resolve) => setTimeout(resolve, 10))
    // Close waits for the read still in flight against the driver.
    expect(closed).toBe(false)

    driver.release()
    await closing
    expect(b.ends).toStrictEqual([{ kind: 'closed' }])
    expect(pinner.ends).toStrictEqual([{ kind: 'closed' }])
  })

  it('ends a subscription made after close without delivering', async () => {
    const driver = new FakeDriver()
    const hub = new StreamHub(driver)
    await hub.close()

    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await waitFor(() => a.ends.length === 1)
    expect(a.ends).toStrictEqual([{ kind: 'closed' }])
    expect(driver.reads()).toBe(0)
  })
})

/** A hub with jitter pinned to exactly 1, so schedule tests see round delays. */
const hubWith = (driver: FakeDriver, options: object = {}): StreamHub =>
  new StreamHub(driver, { random: () => 0.5, ...options })

describe('the backstop schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('doubles from the fast base to its cap while nothing has poked', async () => {
    const driver = new FakeDriver()
    const hub = hubWith(driver, { notifier: new LocalLogNotifier() })
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(driver.reads()).toBe(1)

    // A notifier exists but has never poked, so the entry must stay on the
    // fast schedule: 250, 500, 1000, 2000, then capped at 2000.
    for (const delay of [250, 500, 1000, 2000, 2000]) {
      const before = driver.reads()
      // oxlint-disable-next-line eslint/no-await-in-loop -- stepping fake time one interval at a time
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(driver.reads()).toBe(before)
      // oxlint-disable-next-line eslint/no-await-in-loop -- stepping fake time one interval at a time
      await vi.advanceTimersByTimeAsync(1)
      expect(driver.reads()).toBe(before + 1)
    }

    await hub.close()
  })

  it('resets to base after a read that found something', async () => {
    const driver = new FakeDriver()
    const hub = hubWith(driver)
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)

    // Two empty reads push the delay to 500, then a record arrives.
    await vi.advanceTimersByTimeAsync(250)
    driver.append(STREAM, 1)
    await vi.advanceTimersByTimeAsync(500)
    expect(a.seqs).toStrictEqual([1])

    // The non-empty read reset the backoff, so the next wait is 250 again.
    const before = driver.reads()
    await vi.advanceTimersByTimeAsync(249)
    expect(driver.reads()).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(driver.reads()).toBe(before + 1)

    await hub.close()
  })

  it('starts slow from birth under trustedWake', async () => {
    const driver = new FakeDriver()
    const hub = hubWith(driver, { trustedWake: true })
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(driver.reads()).toBe(1)

    // No poke ever arrived, yet the first backstop wait is already 1000.
    await vi.advanceTimersByTimeAsync(999)
    expect(driver.reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(driver.reads()).toBe(2)

    await hub.close()
  })

  it('moves to the slow schedule once a poke has proven the wake source', async () => {
    const driver = new FakeDriver()
    const notifier = new LocalLogNotifier()
    const hub = hubWith(driver, { notifier })
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)

    driver.append(STREAM, 1)
    notifier.notify(STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(a.seqs).toStrictEqual([1])
    const before = driver.reads()

    // Earned: the next backstop wait is 1000, not 250.
    await vi.advanceTimersByTimeAsync(999)
    expect(driver.reads()).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(driver.reads()).toBe(before + 1)

    await hub.close()
  })

  it('honours an explicit pollIntervalMs with an 8x cap', async () => {
    const driver = new FakeDriver()
    const hub = hubWith(driver, { pollIntervalMs: 20 })
    const a = new Recorder()
    a.subscribe(hub, STREAM, 1)
    await vi.advanceTimersByTimeAsync(0)
    expect(driver.reads()).toBe(1)

    // 20, 40, 80, 160, then capped at 160.
    for (const delay of [20, 40, 80, 160, 160]) {
      const before = driver.reads()
      // oxlint-disable-next-line eslint/no-await-in-loop -- stepping fake time one interval at a time
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(driver.reads()).toBe(before)
      // oxlint-disable-next-line eslint/no-await-in-loop -- stepping fake time one interval at a time
      await vi.advanceTimersByTimeAsync(1)
      expect(driver.reads()).toBe(before + 1)
    }

    await hub.close()
  })
})
