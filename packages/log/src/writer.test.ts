import {
  conversationId,
  runId,
  tenantId,
  type ConversationId,
  type TenantId,
} from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import {
  StaleEpochError,
  type AppendHandle,
  type Checkpoint,
  type LogRecord,
  type ConversationQuery,
  type OpenOptions,
  type OpenedStream,
  type StorageDriver,
} from './driver.js'
import { LocalLogNotifier } from './notifier.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'
import { openWriter } from './writer.js'

const STREAM: StreamId = {
  scope: 'run',
  tenantId: tenantId('acme'),
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

/**
 * The smallest driver that still enforces the contract, so these tests exercise
 * the writer rather than SQLite. The real driver is qualified by
 * `@rrharvey/whorl-conformance`.
 */
class MemoryDriver implements StorageDriver {
  readonly #streams = new Map<
    string,
    { id: StreamId; epoch: number; principal: string | undefined; records: LogRecord[] }
  >()
  /** Reader positions, by stream key and then reader name. */
  readonly #checkpoints = new Map<string, Map<string, number>>()
  /** Every batch handed to `append`, in the order it arrived. */
  readonly batches: LogRecord[][] = []
  /** Set to fail the next append, standing in for a disk that gave out. */
  failNextAppend: Error | undefined

  open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    const key = streamKey(stream)
    const state = this.#streams.get(key) ?? {
      id: stream,
      epoch: 0,
      principal: undefined,
      records: [],
    }
    state.epoch += 1
    state.principal ??= options.principal
    this.#streams.set(key, state)

    const epoch = state.epoch
    const handle: AppendHandle = {
      epoch,
      append: async (records) => {
        const current = this.#streams.get(key)
        if (current === undefined || current.epoch !== epoch) {
          throw new StaleEpochError(key, epoch, current?.epoch ?? 0)
        }
        const failure = this.failNextAppend
        if (failure !== undefined) {
          this.failNextAppend = undefined
          throw failure
        }
        this.batches.push([...records])
        current.records.push(...records)
        await Promise.resolve()
      },
      close: () => Promise.resolve(),
    }
    return Promise.resolve({ handle, tailSeq: state.records.at(-1)?.seq ?? 0 })
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    const state = this.#streams.get(streamKey(stream))
    const records = (state?.records ?? []).filter((r) => r.seq >= fromSeq).slice(0, limit)
    return Promise.resolve(records)
  }

  listStreams(scope: ConversationScope): Promise<readonly StreamId[]> {
    const matches = [...this.#streams.values()]
      .map((state) => state.id)
      .filter((id) => id.tenantId === scope.tenantId && id.conversationId === scope.conversationId)
    return Promise.resolve(matches.toSorted((a, b) => streamKey(a).localeCompare(streamKey(b))))
  }

  listConversations(query: ConversationQuery): Promise<readonly ConversationId[]> {
    const matching = new Set<ConversationId>()
    for (const state of this.#streams.values()) {
      if (state.id.tenantId !== query.tenantId) continue
      if (query.principal !== undefined && state.principal !== query.principal) continue
      matching.add(state.id.conversationId)
    }
    return Promise.resolve([...matching].slice(0, query.limit ?? 100))
  }

  listTenants(): Promise<readonly TenantId[]> {
    const tenants = new Set([...this.#streams.values()].map((state) => state.id.tenantId))
    return Promise.resolve([...tenants].toSorted())
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return Promise.resolve(this.#checkpoints.get(streamKey(stream))?.get(reader) ?? 0)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    const key = streamKey(stream)
    const byReader = this.#checkpoints.get(key) ?? new Map<string, number>()
    byReader.set(reader, seq)
    this.#checkpoints.set(key, byReader)
    return Promise.resolve()
  }

  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    const byReader = this.#checkpoints.get(streamKey(stream)) ?? new Map<string, number>()
    const found = [...byReader].map(([reader, seq]) => ({ reader, stream, seq }))
    return Promise.resolve(found.toSorted((a, b) => a.reader.localeCompare(b.reader)))
  }

  putBlob(): Promise<string> {
    return Promise.reject(new Error('this fake stores no blobs'))
  }
  readBlob(): Promise<undefined> {
    return Promise.resolve(undefined)
  }
  destroyConversation(): Promise<void> {
    // Nothing here deletes anything. These tests are about the writer, and the
    // real behaviour is qualified by `@rrharvey/whorl-conformance`.
    return Promise.resolve()
  }

  close(): Promise<void> {
    return Promise.resolve()
  }
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('seq assignment', () => {
  it('starts at 1, leaving 0 as the "no events yet" sentinel', async () => {
    const writer = await openWriter(new MemoryDriver(), STREAM)
    expect(writer.durableSeq).toBe(0)
    expect(writer.append(bytes('a'))).toBe(1)
    expect(writer.append(bytes('b'))).toBe(2)
  })

  it('recovers from the durable tail, not from process memory', async () => {
    const driver = new MemoryDriver()
    const first = await openWriter(driver, STREAM)
    await first.appendDurable(bytes('a'))
    await first.appendDurable(bytes('b'))
    await first.close()

    const resumed = await openWriter(driver, STREAM)
    expect(resumed.durableSeq).toBe(2)
    expect(resumed.append(bytes('c'))).toBe(3)
  })

  it('keeps sequence spaces separate per stream', async () => {
    const driver = new MemoryDriver()
    const runWriter = await openWriter(driver, STREAM)
    const conversationWriter = await openWriter(driver, {
      scope: 'conversation',
      tenantId: tenantId('acme'),
      conversationId: conversationId('conv_1'),
    })

    await runWriter.appendDurable(bytes('a'))
    await runWriter.appendDurable(bytes('b'))
    expect(await conversationWriter.appendDurable(bytes('c'))).toBe(1)
  })
})

describe('a mint callback', () => {
  it('sees the seq its own record is about to take', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    await writer.appendDurable((seq) => bytes(`record ${seq}`))
    await writer.appendDurable((seq) => bytes(`record ${seq}`))

    const records = await driver.read(STREAM, 1, 100)
    expect(records.map((r) => new TextDecoder().decode(r.bytes))).toStrictEqual([
      'record 1',
      'record 2',
    ])
  })

  it('leaves the sequence untouched when it throws', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    expect(() =>
      writer.append(() => {
        throw new Error('could not encode')
      }),
    ).toThrow('could not encode')

    // The failed mint took no number, so the next append gets 1 and the prefix
    // stays gapless.
    expect(await writer.appendDurable(bytes('a'))).toBe(1)
  })
})

describe('flushThrough', () => {
  it('buffers until a barrier', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    writer.append(bytes('a'))
    writer.append(bytes('b'))
    expect(driver.batches).toHaveLength(0)
    expect(writer.durableSeq).toBe(0)

    await writer.flushThrough(2)
    expect(driver.batches).toHaveLength(1)
    expect(writer.durableSeq).toBe(2)
  })

  it('flushes everything before the barrier, in order', async () => {
    // A barrier does not write one record. It flushes the buffer through that
    // record, which is what keeps the prefix gapless.
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    writer.append(bytes('a'))
    writer.append(bytes('b'))
    const third = writer.append(bytes('c'))
    await writer.flushThrough(third)

    expect(driver.batches[0]?.map((r) => r.seq)).toStrictEqual([1, 2, 3])
  })

  it('leaves records after the barrier buffered', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    const first = writer.append(bytes('a'))
    writer.append(bytes('b'))
    await writer.flushThrough(first)

    expect(driver.batches[0]?.map((r) => r.seq)).toStrictEqual([1])
    expect(writer.durableSeq).toBe(1)
    expect(writer.bufferedSeq).toBe(2)
  })

  it('does nothing when the target is already durable', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)
    await writer.appendDurable(bytes('a'))
    await writer.flushThrough(1)
    expect(driver.batches).toHaveLength(1)
  })

  it('never lets two batches reach the driver out of order', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    const first = writer.append(bytes('a'))
    const second = writer.append(bytes('b'))
    const third = writer.append(bytes('c'))

    // Concurrent barriers, awaited out of order on purpose.
    const flushes = [
      writer.flushThrough(third),
      writer.flushThrough(first),
      writer.flushThrough(second),
    ]
    await Promise.all(flushes)

    const written = driver.batches.flat().map((r) => r.seq)
    expect(written).toStrictEqual([1, 2, 3])
  })
})

describe('a failed flush', () => {
  it('fails every later flush rather than writing over the gap', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    driver.failNextAppend = new Error('disk gave out')
    writer.append(bytes('a'))
    writer.append(bytes('b'))

    await expect(writer.flushThrough(1)).rejects.toThrow('disk gave out')
    // The second record would land on top of a hole, so it must not land.
    await expect(writer.flushThrough(2)).rejects.toThrow('disk gave out')
    expect(driver.batches).toHaveLength(0)
  })

  it('refuses further appends', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    driver.failNextAppend = new Error('disk gave out')
    writer.append(bytes('a'))
    await expect(writer.flushThrough(1)).rejects.toThrow('disk gave out')

    expect(() => writer.append(bytes('b'))).toThrow('disk gave out')
  })
})

describe('a zombie writer', () => {
  it('is refused, and the surviving epoch keeps a gapless prefix', async () => {
    const driver = new MemoryDriver()
    const zombie = await openWriter(driver, STREAM)
    await zombie.appendDurable(bytes('a'))

    // A new process resumes while the old one still holds its handle.
    const survivor = await openWriter(driver, STREAM)
    expect(survivor.epoch).toBeGreaterThan(zombie.epoch)

    zombie.append(bytes('zombie'))
    await expect(zombie.flushThrough(2)).rejects.toThrow(StaleEpochError)

    await survivor.appendDurable(bytes('b'))
    const records = await driver.read(STREAM, 1, 100)
    expect(records.map((r) => r.seq)).toStrictEqual([1, 2])
    expect(records.map((r) => new TextDecoder().decode(r.bytes))).toStrictEqual(['a', 'b'])
  })
})

describe('close', () => {
  it('flushes what is buffered, because a clean shutdown is not a crash', async () => {
    const driver = new MemoryDriver()
    const writer = await openWriter(driver, STREAM)

    writer.append(bytes('a'))
    writer.append(bytes('b'))
    await writer.close()

    expect((await driver.read(STREAM, 1, 100)).map((r) => r.seq)).toStrictEqual([1, 2])
  })
})

describe('the notifier poke', () => {
  it('fires once per successful flush, carrying the durable seq', async () => {
    const notifier = new LocalLogNotifier()
    const hints: number[] = []
    notifier.watch(STREAM, (tailSeq) => hints.push(tailSeq))
    const writer = await openWriter(new MemoryDriver(), STREAM, { notifier })

    writer.append(bytes('a'))
    writer.append(bytes('b'))
    await writer.flushThrough(2)
    await writer.appendDurable(bytes('c'))

    expect(hints).toStrictEqual([2, 3])
  })

  it('stays quiet for a flush that wrote nothing', async () => {
    const notifier = new LocalLogNotifier()
    const hints: number[] = []
    notifier.watch(STREAM, (tailSeq) => hints.push(tailSeq))
    const writer = await openWriter(new MemoryDriver(), STREAM, { notifier })

    await writer.appendDurable(bytes('a'))
    // Already durable through 1, so this flush has nothing to write.
    await writer.flushThrough(1)

    expect(hints).toStrictEqual([1])
  })

  it('stays quiet when the append fails', async () => {
    const driver = new MemoryDriver()
    const notifier = new LocalLogNotifier()
    const hints: number[] = []
    notifier.watch(STREAM, (tailSeq) => hints.push(tailSeq))
    const writer = await openWriter(driver, STREAM, { notifier })

    driver.failNextAppend = new Error('disk gave out')
    writer.append(bytes('a'))
    await expect(writer.flushThrough(1)).rejects.toThrow('disk gave out')

    expect(hints).toStrictEqual([])
  })

  it('survives a listener that throws, without poisoning the writer', async () => {
    const notifier = new LocalLogNotifier()
    notifier.watch(STREAM, () => {
      throw new Error('bad listener')
    })
    const writer = await openWriter(new MemoryDriver(), STREAM, { notifier })

    // The flush must succeed and later flushes must keep working.
    await expect(writer.appendDurable(bytes('a'))).resolves.toBe(1)
    await expect(writer.appendDurable(bytes('b'))).resolves.toBe(2)
  })
})
