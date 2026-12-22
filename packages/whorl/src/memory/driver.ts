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

import type { ConversationId, PrincipalId, TenantId } from '../events/index.js'
import {
  DestroyRacedError,
  StaleEpochError,
  StreamDestroyedError,
  type AppendHandle,
  type BlobRecord,
  type Checkpoint,
  type ConversationQuery,
  type ConversationScope,
  type LogRecord,
  type OpenOptions,
  type OpenedStream,
  type RecentConversation,
  type RecentConversationsQuery,
  type StorageDriver,
  type StreamId,
  type VerifiedTail,
} from '../log/index.js'
import { blobHash, blobUri } from '../log/driver.js'
import { streamKey } from '../log/stream.js'

interface StreamState {
  readonly id: StreamId
  epoch: number
  principal: PrincipalId | undefined
  records: LogRecord[]
  /** Set once, when the stream is first opened, so streams have a creation order. */
  readonly created: number
  /** Set on the first open and bumped on append, so "most recently active" has an order. */
  updated: number
  /**
   * The tombstone. The entry outlives its records so a writer that was stalled
   * since before the deletion halts instead of appending to a stream that would
   * then look brand new.
   */
  destroyed: boolean
}

interface Watcher {
  readonly listener: (tailSeq: number) => void
  /** Cleared on abort or close, checked again at fire time — a hint queued
   * before the abort must not land after it. */
  active: boolean
  readonly settle: () => void
}

/**
 * One conversation's blob namespace, keyed the way the driver's maps are. A
 * plain `tenant:conversation` join would give tenant `a` with conversation
 * `b:c` the files of tenant `a:b` with conversation `c`.
 */
function blobNamespace(scope: ConversationScope): string {
  return streamKey({ scope: 'conversation', ...scope })
}

/**
 * A storage driver that keeps the log in memory, for tests and short-lived tools.
 *
 * @stable
 */
export class MemoryDriver implements StorageDriver {
  readonly #streams = new Map<string, StreamState>()
  /** Reader positions, by stream key and then reader name. */
  readonly #checkpoints = new Map<string, Map<string, number>>()
  /** Blob bytes by conversation, then by content hash. */
  readonly #blobs = new Map<string, Map<string, Uint8Array>>()
  readonly #watchers = new Map<string, Set<Watcher>>()
  #tick = 0

  open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    const key = streamKey(stream)
    const state = this.#streams.get(key) ?? {
      id: stream,
      epoch: 0,
      principal: undefined,
      records: [],
      created: this.#nextTick(),
      updated: 0,
      destroyed: false,
    }
    // A stream that does not exist yet has no tombstone of its own, so the
    // conversation's other streams answer for it.
    if (
      state.destroyed ||
      this.#isDestroyed({ tenantId: stream.tenantId, conversationId: stream.conversationId })
    ) {
      return Promise.reject(new StreamDestroyedError(key))
    }
    state.epoch += 1
    // Kept from the first open, so resuming never rewrites who started it.
    state.principal ??= options.principal
    // Only the first open counts as activity. Opening an existing stream again,
    // as a host does to read it, must not move its conversation up a list.
    if (!this.#streams.has(key)) state.updated = this.#nextTick()
    this.#streams.set(key, state)

    const epoch = state.epoch
    const handle: AppendHandle = {
      epoch,
      // Async so a stale epoch rejects the returned promise, as the contract
      // says, instead of throwing at the call site.
      append: async (records) => {
        const current = this.#streams.get(key)
        // Checked before the epoch, so a writer holding a handle from before
        // the deletion is told what actually happened rather than being told it
        // lost a race to a writer that does not exist.
        if (current?.destroyed === true) throw new StreamDestroyedError(key)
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

  listStreams(
    scope: ConversationScope,
    options: { readonly after?: StreamId } = {},
  ): Promise<readonly StreamId[]> {
    // A cursor the driver does not hold live asks for the whole list.
    const cursor =
      options.after === undefined ? undefined : this.#streams.get(streamKey(options.after))
    const after = cursor === undefined || cursor.destroyed ? -1 : cursor.created
    const matches = [...this.#streams.values()]
      .filter((state) => !state.destroyed && state.created > after)
      .filter(
        (state) =>
          state.id.tenantId === scope.tenantId && state.id.conversationId === scope.conversationId,
      )
    // Oldest first, which is the order the streams were created in.
    return Promise.resolve(matches.toSorted((a, b) => a.created - b.created).map((s) => s.id))
  }

  // `async` only so a caller's mistake comes back as a rejection, the same way
  // the SQLite driver reports it.
  // oxlint-disable-next-line eslint/require-await
  async listConversations(query: ConversationQuery): Promise<readonly ConversationId[]> {
    // A conversation's activity is its most recently touched stream, and it
    // matches a principal when any of its streams was opened by them.
    const latest = new Map<ConversationId, number>()
    const matched = new Set<ConversationId>()
    for (const state of this.#streams.values()) {
      if (state.destroyed || state.id.tenantId !== query.tenantId) continue
      const conversation = state.id.conversationId
      latest.set(conversation, Math.max(latest.get(conversation) ?? 0, state.updated))
      if (query.principal === undefined || state.principal === query.principal) {
        matched.add(conversation)
      }
    }
    const byId = query.order === 'id'
    if (query.after !== undefined && !byId) {
      throw new RangeError('after is only meaningful with order: "id"')
    }
    const after = query.after
    const page = after === undefined ? [...matched] : [...matched].filter((id) => id > after)
    // Plain string order for `id`, to match what SQLite's default collation
    // gives the other driver. Conversation ids are ASCII, so the two agree.
    const ordered = byId
      ? page.toSorted()
      : page.toSorted((a, b) => (latest.get(b) ?? 0) - (latest.get(a) ?? 0))
    return ordered.slice(0, query.limit ?? 100)
  }

  // `async` for the reason `listConversations` gives.
  // oxlint-disable-next-line eslint/require-await
  async listRecentConversations(
    query: RecentConversationsQuery,
  ): Promise<readonly RecentConversation[]> {
    const limit = query.limit ?? 100
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const latest = new Map<ConversationId, number>()
    const matched = new Set<ConversationId>()
    for (const state of this.#streams.values()) {
      if (state.destroyed || state.id.tenantId !== query.tenantId) continue
      const conversation = state.id.conversationId
      latest.set(conversation, Math.max(latest.get(conversation) ?? 0, state.updated))
      if (query.principal === undefined || state.principal === query.principal) {
        matched.add(conversation)
      }
    }
    return [...latest]
      .filter(([id]) => matched.has(id))
      .map(([id, activity]) => ({ conversationId: id, activity }))
      .filter((row) => query.before === undefined || row.activity < query.before)
      .toSorted((a, b) => b.activity - a.activity)
      .slice(0, limit)
  }

  listTenants(): Promise<readonly TenantId[]> {
    const live = [...this.#streams.values()].filter((state) => !state.destroyed)
    const tenants = new Set(live.map((state) => state.id.tenantId))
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

  putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string> {
    if (this.#isDestroyed(scope)) {
      // The conversation's own stream key names the conversation, which is what
      // was destroyed. There is no stream behind a blob to name instead.
      return Promise.reject(
        new StreamDestroyedError(streamKey({ scope: 'conversation', ...scope })),
      )
    }
    const namespace = this.#blobs.get(blobNamespace(scope)) ?? new Map<string, Uint8Array>()
    // Keyed on the content hash, so the same content twice is one entry. The
    // first copy is kept rather than overwritten: equal hashes mean equal bytes,
    // so there is nothing to choose between them.
    if (!namespace.has(blob.hash)) namespace.set(blob.hash, blob.bytes)
    this.#blobs.set(blobNamespace(scope), namespace)
    return Promise.resolve(blobUri(blob.hash))
  }

  readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined> {
    const hash = blobHash(uri)
    if (hash === undefined) return Promise.resolve(undefined)
    return Promise.resolve(this.#blobs.get(blobNamespace(scope))?.get(hash))
  }

  /**
   * Whether this conversation has been destroyed, which the tombstone on any
   * one of its streams says. A conversation with no streams at all has not
   * been destroyed — it has not been started.
   */
  #isDestroyed(scope: ConversationScope): boolean {
    for (const state of this.#streams.values()) {
      if (
        state.destroyed &&
        state.id.tenantId === scope.tenantId &&
        state.id.conversationId === scope.conversationId
      ) {
        return true
      }
    }
    return false
  }

  destroyConversation(scope: ConversationScope, verified: readonly VerifiedTail[]): Promise<void> {
    const promised = new Map(verified.map((one) => [streamKey(one.stream), one.tailSeq]))
    const live = [...this.#streams].filter(
      ([, state]) =>
        !state.destroyed &&
        state.id.tenantId === scope.tenantId &&
        state.id.conversationId === scope.conversationId,
    )

    // Compare-and-set against what the gate measured, for every stream, before
    // anything is removed. A stream that grew, or one that was not there when
    // the gate looked, means the gate was computed against a conversation that
    // has changed since — so the caller runs it again.
    for (const [key, state] of live) {
      const actual = state.records.at(-1)?.seq ?? 0
      const claimed = promised.get(key)
      if (claimed !== actual) {
        return Promise.reject(new DestroyRacedError(key, claimed, actual))
      }
    }

    for (const [key, state] of live) {
      state.records = []
      state.destroyed = true
      // The principal goes with the content. It is a stand-in id, not a
      // name, but a tombstone that keeps it still links a person to a
      // conversation that was erased, and nothing left here needs it.
      state.principal = undefined
      state.updated = this.#nextTick()
      this.#checkpoints.delete(key)
    }
    // The blob namespace goes with the records. This is the whole of blob
    // collection — see `StorageDriver.putBlob`.
    this.#blobs.delete(blobNamespace(scope))
    return Promise.resolve()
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
