/**
 * The properties the projection machinery gained when metrics needed a fold
 * that holds state across events. `packages/audit` covers the rest of the loop,
 * because its suite was written against this code before it moved here.
 *
 * The driver is a local fake rather than `@rrharvey/whorl/memory`, which is what
 * every other test in this package does: the memory driver depends on this
 * package, so reaching for it here would be a circular reference.
 */

import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type DurableEvent,
  type RunScopedEvent,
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
import { createProjection, type ProjectionBatch, type ProjectionStore } from './projection.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'

const TENANT_ID = tenantId('tenant_1')
const CONVERSATION_ID = conversationId('conv_1')
const RUN_ID = runId('run_1')

const RUN_STREAM: StreamId = {
  scope: 'run',
  tenantId: TENANT_ID,
  conversationId: CONVERSATION_ID,
  runId: RUN_ID,
}

/** What the test fold produces: an event, and what it had seen before it. */
interface Note {
  readonly id: string
  readonly seq: number
  /** The `mark` of the last `open` event this fold saw, or `none`. */
  readonly sawOpen: string
}

function event(seq: number, mark: string, kind: 'open' | 'close'): RunScopedEvent {
  return {
    id: eventId(`evt_${seq}`),
    type: `test.${kind}`,
    ev: 1,
    v: 1,
    conversationId: CONVERSATION_ID,
    seq,
    ts: 1000 + seq,
    traceId: traceId('trace_1'),
    tenantId: TENANT_ID,
    initiator: 'system',
    principal: principalId('usr_1'),
    runId: RUN_ID,
    durability: 'durable',
    payload: { mark },
  }
}

function encoded(one: RunScopedEvent): LogRecord {
  return { seq: one.seq, bytes: encodeEvent(one) }
}

/** A record no decoder will accept, for the stop-and-skip cases. */
function garbage(seq: number): LogRecord {
  return { seq, bytes: new TextEncoder().encode('not an event') }
}

/** Enough driver for a reader: records to page through, and a checkpoint row. */
class FakeDriver implements StorageDriver {
  readonly #records: LogRecord[] = []
  readonly #checkpoints = new Map<string, number>()

  add(records: readonly LogRecord[]): void {
    this.#records.push(...records)
  }

  read(_stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    return Promise.resolve(this.#records.filter((r) => r.seq >= fromSeq).slice(0, limit))
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return Promise.resolve(this.#checkpoints.get(`${reader}/${streamKey(stream)}`) ?? 0)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    this.#checkpoints.set(`${reader}/${streamKey(stream)}`, seq)
    return Promise.resolve()
  }

  // Nothing below is reached by a projection following one named stream.
  open(_stream: StreamId, _options?: OpenOptions): Promise<OpenedStream> {
    return Promise.reject(new Error('a projection never opens a stream'))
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

class NoteStore implements ProjectionStore<Note> {
  readonly batches: Array<ProjectionBatch<Note>> = []
  readonly notes = new Map<string, Note>()

  append(batch: ProjectionBatch<Note>): Promise<void> {
    this.batches.push(batch)
    for (const note of batch.records) this.notes.set(note.id, note)
    return Promise.resolve()
  }
}

/**
 * A fold that carries one piece of state across events — the last `open` it
 * saw — which is the whole reason the seam admits one.
 */
function statefulFold(fromSeq?: number) {
  let sawOpen = 'none'
  return {
    ...(fromSeq === undefined ? {} : { fromSeq }),
    fold: (one: DurableEvent): readonly Note[] => {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { mark } = one.payload as { mark: string }
      if (one.type === 'test.open') {
        sawOpen = mark
        return []
      }
      return [{ id: one.id, seq: one.seq, sawOpen }]
    },
  }
}

const open: Array<{ close: () => Promise<void> }> = []

function newHub(driver: FakeDriver): StreamHub {
  // A short backstop so a test that waits for live records is not waiting on
  // the default schedule.
  const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
  open.push({ close: () => hub.close() })
  return hub
}

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

describe('replaying below the checkpoint', () => {
  it('rebuilds the state a restart lost, and writes nothing from what it re-read', async () => {
    const driver = new FakeDriver()
    driver.add([encoded(event(1, 'a', 'open'))])

    // The first pass folds the opening event and checkpoints past it.
    const first = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store: new NoteStore(),
      reader: 'notes',
      openStream: () => statefulFold(),
    })
    await first.follow(RUN_STREAM)
    await first.stop()
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(1)

    driver.add([encoded(event(2, 'a', 'close'))])

    const store = new NoteStore()
    const second = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store,
      reader: 'notes',
      openStream: () => statefulFold(1),
    })
    await second.follow(RUN_STREAM)

    // The pairing survived the restart. Without the rewind `sawOpen` would read
    // `none`, which is the failure that passes every single-process test.
    expect([...store.notes.values()]).toStrictEqual([{ id: 'evt_2', seq: 2, sawOpen: 'a' }])
    // And the replayed record produced nothing, because it was already durable
    // before the checkpoint passed it.
    expect(store.notes.has('evt_1')).toBe(false)
    await second.stop()
  })

  it('never moves a checkpoint backwards, even when a batch starts below it', async () => {
    const driver = new FakeDriver()
    driver.add([
      encoded(event(1, 'a', 'open')),
      encoded(event(2, 'a', 'close')),
      encoded(event(3, 'b', 'open')),
    ])
    await driver.saveCheckpoint('notes', RUN_STREAM, 3)

    const store = new NoteStore()
    const projection = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store,
      reader: 'notes',
      openStream: () => statefulFold(1),
    })
    await projection.follow(RUN_STREAM)

    // Every batch claimed a position at or past where the reader already was.
    // A store that writes the checkpoint row itself would otherwise hand the
    // deletion gate a position nothing has folded.
    for (const batch of store.batches) expect(batch.throughSeq).toBeGreaterThanOrEqual(3)
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(3)
    expect(projection.position(RUN_STREAM)).toBe(3)
    await projection.stop()
  })
})

describe('a record it cannot read', () => {
  it('skips one below its checkpoint and keeps the state around it', async () => {
    const driver = new FakeDriver()
    driver.add([encoded(event(1, 'a', 'open')), garbage(2), encoded(event(3, 'a', 'close'))])
    await driver.saveCheckpoint('notes', RUN_STREAM, 2)

    const seen: unknown[] = []
    const store = new NoteStore()
    const projection = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store,
      reader: 'notes',
      openStream: () => statefulFold(1),
      onError: (error) => seen.push(error),
    })
    await projection.follow(RUN_STREAM)

    // Below the checkpoint there is nothing left to write, so stopping would
    // only wedge the reader on ground it has already covered. It says so and
    // carries on, and the state from seq 1 still gets through.
    expect(seen).toHaveLength(1)
    expect([...store.notes.values()]).toStrictEqual([{ id: 'evt_3', seq: 3, sawOpen: 'a' }])
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(3)
    await projection.stop()
  })

  it('stops where it stands when the bad record is one it still has to write', async () => {
    const driver = new FakeDriver()
    driver.add([encoded(event(1, 'a', 'close')), garbage(2), encoded(event(3, 'a', 'close'))])

    const store = new NoteStore()
    const projection = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store,
      reader: 'notes',
      openStream: () => statefulFold(),
      onError: () => {},
    })
    await expect(projection.follow(RUN_STREAM)).rejects.toThrow(/stopped at seq 2/)

    // Everything before the bad record is durable and checkpointed. Nothing
    // after it is, so the hole shows up as lag rather than as silence.
    expect([...store.notes.keys()]).toStrictEqual(['evt_1'])
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(1)
    await projection.stop()
  })
})

describe('a fold that waits', () => {
  it('keeps events in order and writes what the wait produced', async () => {
    const driver = new FakeDriver()
    driver.add([encoded(event(1, 'a', 'open')), encoded(event(2, 'a', 'close'))])
    const store = new NoteStore()
    const inner = statefulFold()
    const projection = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store,
      reader: 'notes',
      openStream: () => ({
        fold: async (one: DurableEvent) => {
          await new Promise((resolve) => setTimeout(resolve, 1))
          return inner.fold(one)
        },
      }),
    })
    open.push({ close: () => projection.stop() })

    await projection.follow(RUN_STREAM)

    expect([...store.notes.values()]).toStrictEqual([{ id: 'evt_2', seq: 2, sawOpen: 'a' }])
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(2)
  })

  it('leaves the checkpoint where it was when the wait rejects', async () => {
    const driver = new FakeDriver()
    driver.add([encoded(event(1, 'a', 'close'))])
    const failure = new Error('the read went wrong')
    const reported: unknown[] = []
    const projection = createProjection<Note>({
      driver,
      hub: newHub(driver),
      store: new NoteStore(),
      reader: 'notes',
      openStream: () => ({ fold: () => Promise.reject(failure) }),
      onError: (error) => reported.push(error),
    })
    open.push({ close: () => projection.stop() })

    await expect(projection.follow(RUN_STREAM)).rejects.toBe(failure)

    expect(reported).toStrictEqual([failure])
    expect(await driver.loadCheckpoint('notes', RUN_STREAM)).toBe(0)
  })
})
