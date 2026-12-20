/**
 * What a projection keeps and reads as a conversation takes more and more run
 * streams: a stream that ended is let go, a conversation can be followed and
 * unfollowed, and each look for new streams reads only what is new.
 *
 * The driver is a local fake with several streams, for the reason the single
 * stream tests give: the memory driver depends on this package. It counts what
 * is read, because "does not grow" is a claim about work and not about results.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type DurableEvent,
} from '../events/index.js'
import { encodeEvent } from '../events/codec.js'
import { eventId } from '../events/ids.js'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  Checkpoint,
  ConversationQuery,
  LogRecord,
  OpenOptions,
  OpenedStream,
  StorageDriver,
} from './driver.js'
import { StreamHub } from './hub.js'
import {
  createProjection,
  ProjectionStoppedError,
  type Projection,
  type ProjectionStore,
} from './projection.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'

const TENANT = tenantId('tenant_1')
const SCOPE: ConversationScope = { tenantId: TENANT, conversationId: conversationId('conv_1') }

const runStream = (name: string): StreamId => ({ scope: 'run', ...SCOPE, runId: runId(name) })

function event(stream: StreamId, seq: number, type: string): DurableEvent {
  return {
    id: eventId(`evt_${streamKey(stream)}_${seq}`),
    type,
    ev: 1,
    v: 1,
    conversationId: SCOPE.conversationId,
    seq,
    ts: 1000 + seq,
    traceId: traceId('trace_1'),
    tenantId: TENANT,
    initiator: 'system',
    principal: principalId('usr_1'),
    durability: 'durable',
    payload: {},
  }
}

const OPEN = 'test.open'
const CLOSE = 'test.close'
const record = (stream: StreamId, seq: number, type: string): LogRecord => ({
  seq,
  bytes: encodeEvent(event(stream, seq, type)),
})

/** Several streams, in creation order, and a count of what readers ask for. */
class StreamsDriver implements StorageDriver {
  readonly #streams = new Map<string, { id: StreamId; records: LogRecord[]; visible: boolean }>()
  readonly #checkpoints = new Map<string, number>()
  readsOf = new Map<string, number>()
  listCalls = 0
  rowsListed = 0

  /** A stream with records. `visible: false` is a stream whose creation has not committed yet. */
  add(id: StreamId, records: readonly LogRecord[], visible = true): void {
    this.#streams.set(streamKey(id), { id, records: [...records], visible })
  }

  reveal(id: StreamId): void {
    const found = this.#streams.get(streamKey(id))
    if (found !== undefined) found.visible = true
  }

  append(id: StreamId, records: readonly LogRecord[]): void {
    this.#streams.get(streamKey(id))?.records.push(...records)
  }

  /** How many streams this reader has checkpointed through `seq`. */
  checkpointedThrough(reader: string, seq: number): number {
    return [...this.#checkpoints].filter(([key, at]) => key.startsWith(`${reader}/`) && at >= seq)
      .length
  }

  totalReads(): number {
    return [...this.readsOf.values()].reduce((sum, count) => sum + count, 0)
  }

  /** Reads of run streams only. The conversation's own stream never ends, so it is always polled. */
  runReads(): number {
    return [...this.readsOf]
      .filter(([key]) => key.startsWith('1:r/'))
      .reduce((sum, [, n]) => sum + n, 0)
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    const key = streamKey(stream)
    this.readsOf.set(key, (this.readsOf.get(key) ?? 0) + 1)
    const records = this.#streams.get(key)?.records ?? []
    return Promise.resolve(records.filter((r) => r.seq >= fromSeq).slice(0, limit))
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return Promise.resolve(this.#checkpoints.get(`${reader}/${streamKey(stream)}`) ?? 0)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    this.#checkpoints.set(`${reader}/${streamKey(stream)}`, seq)
    return Promise.resolve()
  }

  listStreams(
    scope: ConversationScope,
    options: { readonly after?: StreamId } = {},
  ): Promise<readonly StreamId[]> {
    this.listCalls += 1
    const all = [...this.#streams.values()].filter(
      (s) => s.id.tenantId === scope.tenantId && s.id.conversationId === scope.conversationId,
    )
    // Creation order is the order they were added in, including the ones not
    // visible yet, which is what makes a late commit possible.
    const { after } = options
    const cursor =
      after === undefined ? -1 : all.findIndex((s) => streamKey(s.id) === streamKey(after))
    const listed = all
      .slice(cursor + 1)
      .filter((s) => s.visible)
      .map((s) => s.id)
    this.rowsListed += listed.length
    return Promise.resolve(listed)
  }

  open(_stream: StreamId, _options?: OpenOptions): Promise<OpenedStream> {
    return Promise.reject(new Error('a projection never opens a stream'))
  }
  listConversations(_query: ConversationQuery): Promise<readonly []> {
    return Promise.resolve([])
  }
  listTenants(): Promise<readonly []> {
    return Promise.resolve([])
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
    return Promise.resolve()
  }
  close(): Promise<void> {
    return Promise.resolve()
  }
}

const store: ProjectionStore<{ id: string }> = { append: () => Promise.resolve() }

const open: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a hub's reads settle before its driver closes
    await closeable.close()
  }
  open.length = 0
})

interface Rig {
  readonly driver: StreamsDriver
  readonly projection: Projection
  readonly opened: string[]
}

function rig(options: { endsStream?: boolean; discoveryIntervalMs?: number } = {}): Rig {
  const driver = new StreamsDriver()
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  const opened: string[] = []
  const projection = createProjection<{ id: string }>({
    driver,
    hub,
    store,
    reader: 'test',
    discoveryIntervalMs: options.discoveryIntervalMs ?? 10,
    ...(options.endsStream === false ? {} : { endsStream: (e) => e.type === CLOSE }),
    openStream: (start) => {
      opened.push(streamKey(start.stream))
      return { fold: (e) => [{ id: e.id }] }
    },
  })
  open.push({ close: () => projection.stop() }, { close: () => hub.close() })
  return { driver, projection, opened }
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits until `read` gives the same number three samples running. A late release
 * under load shows up as a count that is still moving, so what is measured after
 * this is the steady state and not a guess at when it began.
 */
async function quiet(read: () => number, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  let last = -1
  let same = 0
  while (same < 3) {
    if (Date.now() > deadline) throw new Error('never went quiet')
    // oxlint-disable-next-line eslint/no-await-in-loop -- sampling is the point
    await settle(20)
    const now = read()
    same = now === last ? same + 1 : 0
    last = now
  }
}

async function until(done: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out waiting')
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling is the point
    await settle(2)
  }
}

const finished = (id: StreamId) => [record(id, 1, OPEN), record(id, 2, CLOSE)]

describe('a stream that ended', () => {
  it('is let go once it has been read through, and its checkpoint stays', async () => {
    const { driver, projection } = rig()
    const stream = runStream('run_1')
    driver.add(stream, finished(stream))

    await projection.follow(stream)
    await until(() => projection.position(stream) === 0)

    expect(await driver.loadCheckpoint('test', stream)).toBe(2)
    // Nothing polls it any more.
    const reads = driver.totalReads()
    await settle(60)
    expect(driver.totalReads()).toBe(reads)
  })

  it('is kept while it has not ended, and while a record follows what looked like the end', async () => {
    const { driver, projection } = rig()
    const live = runStream('run_live')
    const odd = runStream('run_odd')
    driver.add(live, [record(live, 1, OPEN)])
    driver.add(odd, [record(odd, 1, OPEN), record(odd, 2, CLOSE), record(odd, 3, OPEN)])

    await projection.follow(live)
    await projection.follow(odd)
    await settle(40)

    expect(projection.position(live)).toBe(1)
    expect(projection.position(odd)).toBe(3)
    // Both are still being read.
    const reads = driver.totalReads()
    await settle(40)
    expect(driver.totalReads()).toBeGreaterThan(reads)
  })

  it('is let go when it ends after it was followed, and gets no more reads', async () => {
    const { driver, projection } = rig()
    const stream = runStream('run_1')
    driver.add(stream, [record(stream, 1, OPEN)])
    await projection.follow(stream)
    expect(projection.position(stream)).toBe(1)

    driver.append(stream, [record(stream, 2, CLOSE)])
    await until(() => projection.position(stream) === 0)
    expect(await driver.loadCheckpoint('test', stream)).toBe(2)

    const reads = driver.totalReads()
    await settle(60)
    expect(driver.totalReads()).toBe(reads)
  })

  it('is not followed again: asking about it reads its tail and builds nothing', async () => {
    const first = rig()
    const stream = runStream('run_1')
    first.driver.add(stream, finished(stream))
    await first.projection.follow(stream)
    await until(() => first.projection.position(stream) === 0)

    // A new projection over the same checkpoints, as after a restart.
    const second = rig()
    second.driver.add(stream, finished(stream))
    await second.driver.saveCheckpoint('test', stream, 2)
    await second.projection.follow(stream)

    expect(second.opened).toStrictEqual([])
    expect(second.projection.position(stream)).toBe(0)
    // The two reads that showed it ended, and no polling after.
    expect(second.driver.totalReads()).toBe(2)
    await settle(40)
    expect(second.driver.totalReads()).toBe(2)
  })

  it('answers waitFor for a position it reached, and refuses one it never will', async () => {
    const { driver, projection } = rig()
    const stream = runStream('run_1')
    driver.add(stream, finished(stream))
    await driver.saveCheckpoint('test', stream, 2)

    await expect(projection.waitFor(stream, 2)).resolves.toBeUndefined()
    await expect(projection.waitFor(stream, 3)).rejects.toBeInstanceOf(ProjectionStoppedError)
  })

  it('stays followed when nothing says which events end a stream', async () => {
    const { driver, projection } = rig({ endsStream: false })
    const stream = runStream('run_1')
    driver.add(stream, finished(stream))
    await projection.follow(stream)
    await settle(40)
    expect(projection.position(stream)).toBe(2)
  })
})

describe('following a conversation', () => {
  it('follows its streams, including ones created later', async () => {
    const { driver, projection, opened } = rig()
    const first = runStream('run_1')
    driver.add(first, [record(first, 1, OPEN)])
    await projection.followConversation(SCOPE)

    const later = runStream('run_2')
    driver.add(later, [record(later, 1, OPEN)])
    await until(() => opened.includes(streamKey(later)))
    await until(() => projection.position(later) === 1)
    expect(projection.position(first)).toBe(1)
  })

  it('starts one loop however many times it is asked, and unfollow stops it', async () => {
    const { driver, projection } = rig()
    driver.add(runStream('run_1'), [record(runStream('run_1'), 1, OPEN)])
    await projection.followConversation(SCOPE)
    await projection.followConversation(SCOPE)
    await projection.followConversation(SCOPE)

    await projection.unfollowConversation(SCOPE)
    // Nothing is looking any more. A second loop that survived would keep listing.
    const listed = driver.listCalls
    await settle(60)
    expect(driver.listCalls).toBe(listed)
  })

  it('releases every stream of the conversation when unfollowed, and keeps what it folded', async () => {
    const { driver, projection } = rig()
    const live = runStream('run_live')
    driver.add(live, [record(live, 1, OPEN)])
    await projection.followConversation(SCOPE)
    expect(projection.position(live)).toBe(1)

    await projection.unfollowConversation(SCOPE)

    expect(projection.position(live)).toBe(0)
    expect(await driver.loadCheckpoint('test', live)).toBe(1)
    const reads = driver.totalReads()
    await settle(40)
    expect(driver.totalReads()).toBe(reads)
  })

  it('refuses a call waiting on a stream it unfollows', async () => {
    const { driver, projection } = rig()
    const live = runStream('run_live')
    driver.add(live, [record(live, 1, OPEN)])
    await projection.followConversation(SCOPE)

    const waiting = projection.waitFor(live, 5)
    await projection.unfollowConversation(SCOPE)
    await expect(waiting).rejects.toBeInstanceOf(ProjectionStoppedError)
  })

  it('can be followed again after it was unfollowed', async () => {
    const { driver, projection } = rig()
    const live = runStream('run_live')
    driver.add(live, [record(live, 1, OPEN)])
    await projection.followConversation(SCOPE)
    await projection.unfollowConversation(SCOPE)

    driver.append(live, [record(live, 2, OPEN)])
    await projection.followConversation(SCOPE)
    await until(() => projection.position(live) === 2)
    expect(driver.listCalls).toBeGreaterThan(1)
  })

  it('is safe to unfollow what was never followed', async () => {
    const { projection } = rig()
    await expect(projection.unfollowConversation(SCOPE)).resolves.toBeUndefined()
  })
})

describe('looking for new streams', () => {
  it('reads only what is new, so the work does not grow with the streams the conversation has had', async () => {
    const steady = async (count: number) => {
      const { driver, projection } = rig()
      for (let n = 0; n < count; n += 1) {
        const stream = runStream(`run_${String(n).padStart(4, '0')}`)
        driver.add(stream, finished(stream))
      }
      await projection.followConversation(SCOPE)
      // Every stream has been read to its end, and then let go. What is left is
      // the work the projection does every interval from now on.
      await until(() => driver.checkpointedThrough('test', 2) === count)
      await quiet(() => driver.runReads())
      const reads = driver.runReads()
      const rows = driver.rowsListed
      const calls = driver.listCalls
      await settle(120)
      return {
        reads: driver.runReads() - reads,
        rowsPerList: (driver.rowsListed - rows) / Math.max(1, driver.listCalls - calls),
      }
    }

    const few = await steady(10)
    const many = await steady(400)

    // Every stream ended, so none is read again.
    expect(few.reads).toBe(0)
    expect(many.reads).toBe(0)
    // And a look for new streams reads the overlap, not the 400.
    expect(many.rowsPerList).toBeLessThanOrEqual(16)
  })

  it('finds a stream whose creation committed after a newer one was already seen', async () => {
    const { driver, projection, opened } = rig()
    const a = runStream('run_a')
    const b = runStream('run_b')
    // `a` was created first and has not committed. `b` was created after, and has.
    driver.add(a, [record(a, 1, OPEN)], false)
    driver.add(b, [record(b, 1, OPEN)])
    await projection.followConversation(SCOPE)
    await until(() => opened.includes(streamKey(b)))
    expect(opened).not.toContain(streamKey(a))

    driver.reveal(a)
    await until(() => opened.includes(streamKey(a)))
    await until(() => projection.position(a) === 1)
  })

  it('does not start a stream twice when the overlap lists it again', async () => {
    const { driver, projection, opened } = rig()
    for (let n = 0; n < 5; n += 1) {
      const stream = runStream(`run_${n}`)
      driver.add(stream, [record(stream, 1, OPEN)])
    }
    await projection.followConversation(SCOPE)
    await settle(80)
    // The five runs and the conversation's own stream, each once.
    expect(opened).toHaveLength(6)
    expect(new Set(opened).size).toBe(6)
  })
})
