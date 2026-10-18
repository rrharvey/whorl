import { conversationId, runId, tenantId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import type {
  Checkpoint,
  ConversationQuery,
  LogRecord,
  OpenedStream,
  StorageDriver,
  VerifiedTail,
} from './driver.js'
import { checkDeletionGate, streamTail } from './gate.js'
import { streamKey, type ConversationScope, type StreamId } from './stream.js'

const TENANT = tenantId('acme')
const SCOPE: ConversationScope = { tenantId: TENANT, conversationId: conversationId('conv_1') }

const CONVERSATION: StreamId = {
  scope: 'conversation',
  tenantId: TENANT,
  conversationId: conversationId('conv_1'),
}

const RUN: StreamId = {
  scope: 'run',
  tenantId: TENANT,
  conversationId: conversationId('conv_1'),
  runId: runId('run_1'),
}

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)

/**
 * Enough driver to answer the three questions the gate asks: which streams
 * exist, how far each one reaches, and where every reader saved its place.
 */
class FakeDriver implements StorageDriver {
  readonly #records = new Map<string, LogRecord[]>()
  readonly #checkpoints = new Map<string, Map<string, number>>()
  readonly #streams: StreamId[] = []

  put(stream: StreamId, count: number): void {
    const key = streamKey(stream)
    if (!this.#records.has(key)) {
      this.#records.set(key, [])
      this.#streams.push(stream)
    }
    const records = this.#records.get(key) ?? []
    for (let seq = records.length + 1; seq <= count; seq += 1) {
      records.push({ seq, bytes: encode(`e${seq}`) })
    }
  }

  checkpoint(reader: string, stream: StreamId, seq: number): void {
    const key = streamKey(stream)
    const byReader = this.#checkpoints.get(key) ?? new Map<string, number>()
    byReader.set(reader, seq)
    this.#checkpoints.set(key, byReader)
  }

  open(): Promise<OpenedStream> {
    throw new Error('the gate must never open a stream — that would fence its writer')
  }

  read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    const records = this.#records.get(streamKey(stream)) ?? []
    return Promise.resolve(records.filter((r) => r.seq >= fromSeq).slice(0, limit))
  }

  listStreams(scope: ConversationScope): Promise<readonly StreamId[]> {
    return Promise.resolve(
      this.#streams.filter(
        (id) => id.tenantId === scope.tenantId && id.conversationId === scope.conversationId,
      ),
    )
  }

  listConversations(_query: ConversationQuery): Promise<readonly never[]> {
    return Promise.resolve([])
  }

  listTenants(): Promise<readonly never[]> {
    return Promise.resolve([])
  }

  loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    return Promise.resolve(this.#checkpoints.get(streamKey(stream))?.get(reader) ?? 0)
  }

  saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    this.checkpoint(reader, stream, seq)
    return Promise.resolve()
  }

  listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    const byReader = this.#checkpoints.get(streamKey(stream)) ?? new Map<string, number>()
    return Promise.resolve([...byReader].map(([reader, seq]) => ({ reader, stream, seq })))
  }

  putBlob(): Promise<string> {
    return Promise.reject(new Error('this fake stores no blobs'))
  }
  readBlob(): Promise<undefined> {
    return Promise.resolve(undefined)
  }
  destroyConversation(
    _scope: ConversationScope,
    _verified: readonly VerifiedTail[],
  ): Promise<void> {
    return Promise.resolve()
  }

  close(): Promise<void> {
    return Promise.resolve()
  }
}

describe('streamTail', () => {
  it('pages to the end of a stream', async () => {
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 7)
    expect(await streamTail(driver, CONVERSATION, 2)).toBe(7)
  })

  it('reports 0 for a stream with nothing on it', async () => {
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 0)
    expect(await streamTail(driver, CONVERSATION)).toBe(0)
  })
})

describe('checkDeletionGate', () => {
  it('opens when every gating reader has folded every stream to the end', async () => {
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 3)
    driver.put(RUN, 5)
    driver.checkpoint('audit', CONVERSATION, 3)
    driver.checkpoint('audit', RUN, 5)

    const gate = await checkDeletionGate(driver, [{ reader: 'audit' }], SCOPE)

    expect(gate.open).toBe(true)
    expect(gate.behind).toStrictEqual([])
    expect(gate.verified).toStrictEqual([
      { stream: CONVERSATION, tailSeq: 3 },
      { stream: RUN, tailSeq: 5 },
    ])
  })

  it('stays shut for a reader that is behind on one stream', async () => {
    // A conversation's tool calls live on its runs' streams, so folding the
    // conversation's own stream to the end proves nothing about the rest.
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 3)
    driver.put(RUN, 5)
    driver.checkpoint('audit', CONVERSATION, 3)
    driver.checkpoint('audit', RUN, 2)

    const gate = await checkDeletionGate(driver, [{ reader: 'audit' }], SCOPE)

    expect(gate.open).toBe(false)
    expect(gate.behind).toStrictEqual([{ reader: 'audit', stream: RUN, foldedSeq: 2, tailSeq: 5 }])
    // Measured either way, because the same walk answers both questions.
    expect(gate.verified).toHaveLength(2)
  })

  it('counts a registered reader that has never checkpointed as folding nothing', async () => {
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 2)

    const gate = await checkDeletionGate(driver, [{ reader: 'metrics' }], SCOPE)

    expect(gate.open).toBe(false)
    expect(gate.behind[0]?.foldedSeq).toBe(0)
  })

  it('ignores a reader that saved a place but was never registered', async () => {
    // The driver reports positions and never who should have one. A row from a
    // projection this host does not run must not hold the gate shut forever.
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 2)
    driver.checkpoint('audit', CONVERSATION, 2)
    driver.checkpoint('someone-elses-projection', CONVERSATION, 1)

    const gate = await checkDeletionGate(driver, [{ reader: 'audit' }], SCOPE)
    expect(gate.open).toBe(true)
  })

  it('skips a reader that is still catching up', async () => {
    // A rebuild under a second name starts at 0 and would otherwise drag the
    // gate to the floor for as long as the rebuild takes.
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 4)
    driver.checkpoint('audit', CONVERSATION, 4)
    driver.checkpoint('audit-v2', CONVERSATION, 1)

    const register = [{ reader: 'audit' }, { reader: 'audit-v2', state: 'catching-up' as const }]
    expect((await checkDeletionGate(driver, register, SCOPE)).open).toBe(true)

    // Promoted, and now its position counts.
    const promoted = [{ reader: 'audit' }, { reader: 'audit-v2', state: 'gating' as const }]
    expect((await checkDeletionGate(driver, promoted, SCOPE)).open).toBe(false)
  })

  it('opens on an empty register, which is why one has to be passed on purpose', async () => {
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 9)

    const gate = await checkDeletionGate(driver, [], SCOPE)
    expect(gate.open).toBe(true)
    expect(gate.verified).toStrictEqual([{ stream: CONVERSATION, tailSeq: 9 }])
  })

  it('does not hold a stream nobody wrote to against a reader', async () => {
    // `listStreams` reports a run that opened and died before its first
    // append, and a tail of 0 is something every reader has folded past.
    const driver = new FakeDriver()
    driver.put(CONVERSATION, 1)
    driver.put(RUN, 0)
    driver.checkpoint('audit', CONVERSATION, 1)

    expect((await checkDeletionGate(driver, [{ reader: 'audit' }], SCOPE)).open).toBe(true)
  })

  it('opens for a conversation with no streams at all', async () => {
    const gate = await checkDeletionGate(new FakeDriver(), [{ reader: 'audit' }], SCOPE)
    expect(gate.open).toBe(true)
    expect(gate.verified).toStrictEqual([])
  })
})
