/**
 * A storage driver that keeps everything in process memory.
 *
 * "Durable" here means "in the Map": the data lives exactly as long as the
 * process. So this driver is for tests, examples, and the smallest possible
 * dev setup — never production. What it proves is that the driver contract,
 * `watch` included, is implementable by something other than SQLite; the
 * conformance kit runs against it in full.
 *
 * Ordering uses a monotonic counter instead of a wall clock, the same choice
 * the SQLite driver makes: a clock can go backwards, a counter cannot.
 */

import type { ConversationId, PrincipalId, TenantId } from '@rharvey/whorl-events'
import {
  StaleEpochError,
  streamKey,
  type AppendHandle,
  type Checkpoint,
  type ConversationQuery,
  type ConversationScope,
  type LogRecord,
  type OpenOptions,
  type OpenedStream,
  type StorageDriver,
  type StreamId,
} from '@rharvey/whorl-log'

interface StreamState {
  readonly id: StreamId
  epoch: number
  principal: PrincipalId | undefined
  records: LogRecord[]
  /** Bumped on open and on append, so "most recently active" has an order. */
  updated: number
}

interface Watcher {
  readonly listener: (tailSeq: number) => void
  /** Cleared on abort or close, checked again at fire time — a hint queued
   * before the abort must not land after it. */
  active: boolean
  readonly settle: () => void
}

export class MemoryDriver implements StorageDriver {
  readonly #streams = new Map<string, StreamState>()
  /** Reader positions, by stream key and then reader name. */
  readonly #checkpoints = new Map<string, Map<string, number>>()
  readonly #watchers = new Map<string, Set<Watcher>>()
  #tick = 0

  open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    const key = streamKey(stream)
    const state = this.#streams.get(key) ?? {
      id: stream,
      epoch: 0,
      principal: undefined,
      records: [],
      updated: 0,
    }
    state.epoch += 1
    // Kept from the first open, so resuming never rewrites who started it.
    state.principal ??= options.principal
    state.updated = this.#nextTick()
    this.#streams.set(key, state)

    const epoch = state.epoch
    const handle: AppendHandle = {
      epoch,
      // Async so a stale epoch rejects the returned promise, as the contract
      // says, instead of throwing at the call site.
      append: async (records) => {
        const current = this.#streams.get(key)
        if (current === undefined || current.epoch !== epoch) {
          throw new StaleEpochError(key, epoch, current?.epoch ?? 0)
        }
        current.records.push(...records)
        current.updated = this.#nextTick()
        const tail = current.records.at(-1)
        if (tail !== undefined) this.#fire(key, tail.seq)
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
    // Sorted by key so the order is stable across calls.
    return Promise.resolve(matches.toSorted((a, b) => streamKey(a).localeCompare(streamKey(b))))
  }

  listConversations(query: ConversationQuery): Promise<readonly ConversationId[]> {
    // A conversation's activity is its most recently touched stream, and it
    // matches a principal when any of its streams was opened by them.
    const latest = new Map<ConversationId, number>()
    const matched = new Set<ConversationId>()
    for (const state of this.#streams.values()) {
      if (state.id.tenantId !== query.tenantId) continue
      const conversation = state.id.conversationId
      latest.set(conversation, Math.max(latest.get(conversation) ?? 0, state.updated))
      if (query.principal === undefined || state.principal === query.principal) {
        matched.add(conversation)
      }
    }
    const ordered = [...matched].toSorted((a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0))
    return Promise.resolve(ordered.slice(0, query.limit ?? 100))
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

  watch(stream: StreamId, onAppend: (tailSeq: number) => void, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    const key = streamKey(stream)
    return new Promise((resolve) => {
      const watcher: Watcher = { listener: onAppend, active: true, settle: resolve }
      let watchers = this.#watchers.get(key)
      if (watchers === undefined) {
        watchers = new Set()
        this.#watchers.set(key, watchers)
      }
      watchers.add(watcher)
      signal.addEventListener(
        'abort',
        () => {
          this.#drop(key, watcher)
        },
        { once: true },
      )
    })
  }

  close(): Promise<void> {
    // Settle every outstanding watch so nothing awaits a driver that is gone.
    for (const [key, watchers] of this.#watchers) {
      for (const watcher of watchers) this.#drop(key, watcher)
    }
    this.#streams.clear()
    this.#checkpoints.clear()
    return Promise.resolve()
  }

  /** Delivers a hint to every live watcher of `key`, off the append's own call stack. */
  #fire(key: string, tailSeq: number): void {
    const watchers = this.#watchers.get(key)
    if (watchers === undefined) return
    for (const watcher of watchers) {
      // Deferred so a listener can never re-enter the driver mid-append, and
      // re-checked at fire time so an abort in between wins.
      queueMicrotask(() => {
        if (watcher.active) watcher.listener(tailSeq)
      })
    }
  }

  #drop(key: string, watcher: Watcher): void {
    watcher.active = false
    watcher.settle()
    const watchers = this.#watchers.get(key)
    if (watchers === undefined) return
    watchers.delete(watcher)
    if (watchers.size === 0) this.#watchers.delete(key)
  }

  #nextTick(): number {
    this.#tick += 1
    return this.#tick
  }
}
