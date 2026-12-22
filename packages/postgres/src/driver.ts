/**
 * A storage driver on Postgres, for a host that already runs one.
 *
 * It ports the SQLite driver's schema and its rules. The difference that shapes
 * everything below is concurrency. SQLite has one writer at a time and
 * `node:sqlite` blocks the thread, so nothing can happen between two
 * statements. Here many connections, in many processes, write to the same
 * tables at once, so every check-then-write takes a row lock first and holds it
 * until the write commits.
 *
 * The lock that matters most is on a stream's own `streams` row. An append
 * locks it while it compares the epoch and inserts the records. An open locks
 * it while it bumps the epoch and reads the tail. Destroying a conversation
 * locks every one of its rows before it measures anything. So the three can
 * never interleave on one stream, and the epoch rule holds across processes the
 * way it holds inside one.
 *
 * `watch` uses Postgres `LISTEN/NOTIFY`. Every append sends one notification,
 * carrying the stream key and the new tail, on a single channel per schema. The
 * driver holds one extra connection that listens on that channel and hands each
 * notification to whichever local watchers want that stream. Postgres sends a
 * notification only when the transaction that raised it commits, so a hint
 * never runs ahead of the records it describes.
 */

import {
  conversationId,
  runId,
  tenantId,
  type ConversationId,
  type TenantId,
} from '@rharvey/whorl/events'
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
} from '@rharvey/whorl/log'
import { blobHash, blobUri, streamKey } from '@rharvey/whorl/log/advanced'
import { Client, Pool, escapeIdentifier, type Notification, type PoolClient } from 'pg'
import {
  DEFAULT_SCHEMA,
  assertDurable,
  prepareSchema,
  schemaNames,
  type SchemaNames,
} from './schema.js'

/**
 * Where the driver finds its database. Give one of the two.
 *
 * @stable
 */
export type PostgresDriverOptions = (
  | {
      /**
       * A connection string. The driver opens its own pool from it and closes
       * that pool in {@link PostgresDriver.close}.
       */
      readonly connectionString: string
      readonly pool?: never
    }
  | {
      /**
       * A pool the host already has. The driver borrows connections from it
       * and leaves it open on close, because the host owns it.
       */
      readonly pool: Pool
      readonly connectionString?: never
    }
) & {
  /**
   * The Postgres schema the tables live in. Defaults to `whorl`. Lowercase
   * letters, digits and underscores, at most 56 characters.
   */
  readonly schema?: string
}

/** One local caller of {@link PostgresDriver.watch}. */
interface Watcher {
  readonly listener: (tailSeq: number) => void
  /** Cleared on abort or close and checked again at fire time, so an abort wins. */
  active: boolean
  readonly settle: () => void
}

/** How long to wait before the first try at replacing a lost listener. */
const RECONNECT_FIRST_MS = 1000
/** The longest wait between tries, once they keep failing. */
const RECONNECT_CAP_MS = 30_000
/**
 * Postgres refuses a notification payload of 8000 bytes or more, and the
 * refusal would fail the append that raised it. A hint is allowed to go
 * missing, so a payload too long to send is skipped instead.
 */
const NOTIFY_PAYLOAD_LIMIT = 7999

/**
 * A storage driver that keeps the log in Postgres, so several processes can share it.
 *
 * @stable
 */
export class PostgresDriver implements StorageDriver {
  /**
   * The pool every query goes through.
   *
   * Exposed so a reader can query across conversations in plain SQL, and so
   * stores can keep their own tables in the same database. Writing to the
   * driver's tables through it skips the epoch check, so don't.
   */
  readonly pool: Pool
  /** The Postgres schema holding the tables, unquoted. */
  readonly schema: string

  readonly #names: SchemaNames
  /** The quoted schema, for splicing into SQL. Checked against a strict pattern first. */
  readonly #s: string
  /** Whether {@link close} should end the pool, which it does only for a pool it made. */
  readonly #ownsPool: boolean
  readonly #watchers = new Map<string, Set<Watcher>>()
  /** The connection that holds `LISTEN`. Undefined while it is being replaced. */
  #listener: Client | undefined
  #reconnectDelay = RECONNECT_FIRST_MS
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  /**
   * Connects, creates the schema if it is missing, checks the server is
   * durable, and starts listening.
   *
   * Async because all four talk to the server. The listener is ready before
   * this resolves, so a watch registered right after cannot miss an append
   * that commits right after.
   */
  static async connect(options: PostgresDriverOptions): Promise<PostgresDriver> {
    const names = schemaNames(options.schema ?? DEFAULT_SCHEMA)
    const owned = options.pool === undefined
    const pool = options.pool ?? new Pool({ connectionString: options.connectionString })
    if (owned) {
      // An idle connection that dies (a server restart, a network blip) is
      // reported as an `error` event on the pool. With no handler Node treats
      // that as an uncaught exception and kills the process. The pool already
      // drops the dead connection, so there is nothing more to do here.
      pool.on('error', () => {})
    }
    const driver = new PostgresDriver(pool, names, owned)
    try {
      const client = await pool.connect()
      try {
        await assertDurable(client)
        await prepareSchema(client, names)
      } finally {
        client.release()
      }
      await driver.#listen()
    } catch (error) {
      await driver.close()
      throw error
    }
    return driver
  }

  private constructor(pool: Pool, names: SchemaNames, ownsPool: boolean) {
    this.pool = pool
    this.schema = names.schema
    this.#names = names
    this.#s = names.quoted
    this.#ownsPool = ownsPool
  }

  async open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    this.#assertOpen()
    const key = streamKey(stream)
    const s = this.#s

    // One transaction, because resume needs the epoch and the tail consistent
    // with each other. The upsert locks the stream's row, and an append needs
    // that lock to commit, so no append can land between the bump and the
    // tail read.
    const { epoch, tailSeq } = await this.#transaction(async (client) => {
      // A stream that does not exist yet has no tombstone of its own, so the
      // conversation's other streams answer for it. Without this, a run opened
      // after an erasure would put records back into the erased conversation.
      //
      // A key-share lock, as `putBlob` takes, on the conversation's lowest-keyed
      // stream row. A destruction tombstones every row of the conversation in one
      // transaction and locks them in key order, so this one row speaks for all of
      // them: it is destroyed exactly when they are, and a destruction cannot get
      // past it while this transaction is open. The lock does not block an append
      // or another open, which take weaker locks. This open either lands first,
      // and the destruction then finds a stream its caller never verified and
      // runs again, or sees the tombstone and is refused.
      //
      // One row and not all of them, because a conversation that takes a run
      // stream per model call grows without end, and an open runs on every turn.
      const sibling = await client.query<{ destroyed: boolean }>(
        `SELECT destroyed FROM ${s}.streams
         WHERE tenant = $1 AND conversation = $2
         ORDER BY stream_key
         LIMIT 1
         FOR KEY SHARE`,
        [stream.tenantId, stream.conversationId],
      )
      if (sibling.rows[0]?.destroyed === true) throw new StreamDestroyedError(key)
      const bumped = await client.query<{ epoch: string; destroyed: boolean }>(
        // COALESCE keeps the principal from the first open. Resuming a
        // conversation must not rewrite who started it.
        `WITH tick AS (SELECT nextval('${s}.ticks') AS value)
         INSERT INTO ${s}.streams
           (stream_key, tenant, conversation, run, principal, epoch, created, updated)
         SELECT $1, $2, $3, $4, $5, 1, tick.value, tick.value FROM tick
         ON CONFLICT (stream_key) DO UPDATE SET
           epoch = streams.epoch + 1,
           principal = COALESCE(streams.principal, excluded.principal)
         RETURNING epoch, destroyed`,
        [
          key,
          stream.tenantId,
          stream.conversationId,
          stream.scope === 'run' ? stream.runId : null,
          options.principal ?? null,
        ],
      )
      const row = bumped.rows[0]
      // Throwing rolls the bump back, so a destroyed stream's epoch stays where
      // destruction left it.
      if (row === undefined || row.destroyed) throw new StreamDestroyedError(key)
      return { epoch: asInteger(row.epoch), tailSeq: await tailSeqOf(client, s, key) }
    })

    return { handle: this.#handle(key, epoch), tailSeq }
  }

  async read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    this.#assertOpen()
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const result = await this.pool.query<{ seq: string; bytes: Buffer }>(
      `SELECT seq, bytes FROM ${this.#s}.records
       WHERE stream_key = $1 AND seq >= $2
       ORDER BY seq LIMIT $3`,
      [streamKey(stream), fromSeq, limit],
    )
    return result.rows.map((row) => ({ seq: asInteger(row.seq), bytes: asBytes(row.bytes) }))
  }

  async listStreams(
    scope: ConversationScope,
    options: { readonly after?: StreamId } = {},
  ): Promise<readonly StreamId[]> {
    this.#assertOpen()
    // From `streams`, not `records`, so a run that opened and then died before
    // its first append is still here. Those are the ones recovery cares about.
    // The cursor's creation tick comes from the same statement, and a cursor the
    // driver does not hold live matches nothing, which asks for the whole list.
    // Ticks never repeat, so the order is stable.
    const result = await this.pool.query<{
      tenant: string
      conversation: string
      run: string | null
    }>(
      `SELECT tenant, conversation, run FROM ${this.#s}.streams
       WHERE tenant = $1 AND conversation = $2 AND NOT destroyed
         AND created > COALESCE(
           (SELECT created FROM ${this.#s}.streams WHERE stream_key = $3 AND NOT destroyed),
           -1)
       ORDER BY created, stream_key`,
      [
        scope.tenantId,
        scope.conversationId,
        options.after === undefined ? '' : streamKey(options.after),
      ],
    )
    return result.rows.map((row) => {
      const tenant = tenantId(row.tenant)
      const conversation = conversationId(row.conversation)
      return row.run === null
        ? { scope: 'conversation', tenantId: tenant, conversationId: conversation }
        : {
            scope: 'run',
            tenantId: tenant,
            conversationId: conversation,
            runId: runId(row.run),
          }
    })
  }

  async listConversations(query: ConversationQuery): Promise<readonly ConversationId[]> {
    this.#assertOpen()
    const limit = query.limit ?? 100
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const byId = query.order === 'id'
    if (query.after !== undefined && !byId) {
      throw new RangeError('after is only meaningful with order: "id"')
    }

    // `bool_or(principal = $2)` is the "any stream, not just the first" rule:
    // a conversation two people worked on is findable by both. Activity is the
    // newest tick across all its streams, so a conversation sorts by its runs
    // too, not only by its own stream.
    //
    // The cursor sits in WHERE, not HAVING, because `conversation` is the
    // grouping key. Filtering there drops rows before they are grouped, so page
    // 50 of a walk costs what page 1 does.
    const result = await this.pool.query<{ conversation: string }>(
      `SELECT conversation, MAX(updated) AS activity
       FROM ${this.#s}.streams
       WHERE tenant = $1 AND NOT destroyed AND ($4::text IS NULL OR conversation > $4)
       GROUP BY conversation
       HAVING $2::text IS NULL OR COALESCE(bool_or(principal = $2), false)
       ORDER BY ${byId ? 'conversation' : 'activity DESC, conversation'}
       LIMIT $3`,
      [query.tenantId, query.principal ?? null, limit, query.after ?? null],
    )
    return result.rows.map((row) => conversationId(row.conversation))
  }

  async listRecentConversations(
    query: RecentConversationsQuery,
  ): Promise<readonly RecentConversation[]> {
    this.#assertOpen()
    const limit = query.limit ?? 100
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    // The cursor sits in HAVING, because a conversation's activity is the
    // newest tick across all its streams. In WHERE it would drop a busy
    // conversation's newest streams and list it by an older one. A tick is
    // given to one stream only, so the order has no ties.
    const result = await this.pool.query<{ conversation: string; activity: string }>(
      `SELECT conversation, MAX(updated) AS activity
       FROM ${this.#s}.streams
       WHERE tenant = $1 AND NOT destroyed
       GROUP BY conversation
       HAVING ($2::text IS NULL OR COALESCE(bool_or(principal = $2), false))
         AND ($4::bigint IS NULL OR MAX(updated) < $4)
       ORDER BY activity DESC
       LIMIT $3`,
      [query.tenantId, query.principal ?? null, limit, query.before ?? null],
    )
    return result.rows.map((row) => ({
      conversationId: conversationId(row.conversation),
      activity: asInteger(row.activity),
    }))
  }

  async listTenants(): Promise<readonly TenantId[]> {
    this.#assertOpen()
    // From `streams` again, so a tenant appears the moment it opens anything.
    const result = await this.pool.query<{ tenant: string }>(
      `SELECT DISTINCT tenant FROM ${this.#s}.streams WHERE NOT destroyed ORDER BY tenant`,
    )
    return result.rows.map((row) => tenantId(row.tenant))
  }

  async loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    this.#assertOpen()
    const result = await this.pool.query<{ seq: string }>(
      `SELECT seq FROM ${this.#s}.checkpoints WHERE reader = $1 AND stream_key = $2`,
      [reader, streamKey(stream)],
    )
    const row = result.rows[0]
    return row === undefined ? 0 : asInteger(row.seq)
  }

  async saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    this.#assertOpen()
    await saveCheckpointWith(this.pool, this.schema, reader, stream, seq)
  }

  async listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    this.#assertOpen()
    const result = await this.pool.query<{ reader: string; seq: string }>(
      `SELECT reader, seq FROM ${this.#s}.checkpoints WHERE stream_key = $1 ORDER BY reader`,
      [streamKey(stream)],
    )
    return result.rows.map((row) => ({ reader: row.reader, stream, seq: asInteger(row.seq) }))
  }

  async putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string> {
    this.#assertOpen()
    const s = this.#s
    await this.#transaction(async (client) => {
      // A key-share lock on each of the conversation's stream rows. It does not
      // block appends, which take a weaker lock than destruction does. It does
      // block a destruction already under way, and waits for it to commit, so
      // the blob either lands before the destruction sweeps the namespace or
      // sees the tombstone and is refused. Without it a blob could slip in
      // after the sweep and outlive the erasure meant to take it.
      const rows = await client.query<{ destroyed: boolean }>(
        `SELECT destroyed FROM ${s}.streams
         WHERE tenant = $1 AND conversation = $2
         ORDER BY stream_key
         FOR KEY SHARE`,
        [scope.tenantId, scope.conversationId],
      )
      if (rows.rows.some((row) => row.destroyed)) {
        // The conversation's own stream key names the conversation, which is
        // what was destroyed. There is no stream behind a blob to name instead.
        throw new StreamDestroyedError(streamKey({ scope: 'conversation', ...scope }))
      }
      // DO NOTHING on the content-addressed key, so the same content twice is
      // one row and the second write is not an error.
      await client.query(
        `INSERT INTO ${s}.blobs (tenant, conversation, hash, bytes) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [scope.tenantId, scope.conversationId, blob.hash, blob.bytes],
      )
    })
    return blobUri(blob.hash)
  }

  async readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined> {
    this.#assertOpen()
    const hash = blobHash(uri)
    if (hash === undefined) return undefined
    const result = await this.pool.query<{ bytes: Buffer }>(
      `SELECT bytes FROM ${this.#s}.blobs WHERE tenant = $1 AND conversation = $2 AND hash = $3`,
      [scope.tenantId, scope.conversationId, hash],
    )
    const row = result.rows[0]
    return row === undefined ? undefined : asBytes(row.bytes)
  }

  async destroyConversation(
    scope: ConversationScope,
    verified: readonly VerifiedTail[],
  ): Promise<void> {
    this.#assertOpen()
    const s = this.#s
    const promised = new Map(verified.map((one) => [streamKey(one.stream), one.tailSeq]))

    // One transaction, so a conversation is never half destroyed. Records,
    // checkpoints, blobs and the tombstones all land together or none do.
    await this.#transaction(async (client) => {
      // Lock first, measure second. An append in flight holds its stream's
      // row, so this waits for it to commit and then counts its records. An
      // append that arrives after this takes the lock waits in turn, and then
      // finds the tombstone. Rows are locked in key order so two callers that
      // lock overlapping rows always take them in the same order and never
      // wait on each other in a circle.
      await client.query(
        `SELECT stream_key FROM ${s}.streams
         WHERE tenant = $1 AND conversation = $2 AND NOT destroyed
         ORDER BY stream_key
         FOR UPDATE`,
        [scope.tenantId, scope.conversationId],
      )
      // Read again now that every row is held. A stream opened while the lock
      // was being waited for committed after the statement above took its
      // snapshot, so that statement cannot see it. This one can, and a stream
      // the caller never verified fails the compare-and-set below, which makes
      // the caller run again. Without this read, the stream would survive the
      // erasure.
      const current = await client.query<{ stream_key: string }>(
        `SELECT stream_key FROM ${s}.streams
         WHERE tenant = $1 AND conversation = $2 AND NOT destroyed
         ORDER BY stream_key`,
        [scope.tenantId, scope.conversationId],
      )
      const live = current.rows.map((row) => row.stream_key)

      const tails = await client.query<{ stream_key: string; tail: string }>(
        `SELECT stream_key, MAX(seq) AS tail FROM ${s}.records
         WHERE stream_key = ANY($1::text[])
         GROUP BY stream_key`,
        [live],
      )
      const actual = new Map(tails.rows.map((row) => [row.stream_key, asInteger(row.tail)]))

      // Compare-and-set against what the gate measured. A stream that grew, or
      // one that was not there when the gate looked, means the gate was
      // computed against a conversation that has changed since. Nothing is
      // removed and the caller runs it again.
      for (const key of live) {
        const tail = actual.get(key) ?? 0
        const claimed = promised.get(key)
        if (claimed !== tail) throw new DestroyRacedError(key, claimed, tail)
      }

      await client.query(`DELETE FROM ${s}.blobs WHERE tenant = $1 AND conversation = $2`, [
        scope.tenantId,
        scope.conversationId,
      ])
      await client.query(`DELETE FROM ${s}.records WHERE stream_key = ANY($1::text[])`, [live])
      await client.query(`DELETE FROM ${s}.checkpoints WHERE stream_key = ANY($1::text[])`, [live])
      // The principal goes with the content. It is a stand-in id, never a
      // name, but a tombstone that kept it would still link a person to a
      // conversation that was erased, and nothing left here needs it.
      await client.query(
        `UPDATE ${s}.streams
         SET destroyed = true, principal = NULL, updated = nextval('${s}.ticks')
         WHERE stream_key = ANY($1::text[])`,
        [live],
      )
    })
  }

  watch(stream: StreamId, onAppend: (tailSeq: number) => void, signal: AbortSignal): Promise<void> {
    if (this.#closed) return Promise.reject(new Error('driver is closed'))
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
      signal.addEventListener('abort', () => this.#drop(key, watcher), { once: true })
    })
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#reconnectTimer)
    // Settle every outstanding watch, so nothing awaits a driver that is gone.
    for (const [key, watchers] of this.#watchers) {
      for (const watcher of watchers) this.#drop(key, watcher)
    }
    const listener = this.#listener
    this.#listener = undefined
    if (listener !== undefined) await listener.end().catch(() => {})
    if (this.#ownsPool) await this.pool.end()
  }

  #handle(key: string, epoch: number): AppendHandle {
    const s = this.#s
    return {
      epoch,
      append: async (records) => {
        this.#assertOpen()
        const last = records.at(-1)
        if (last === undefined) return

        await this.#transaction(async (client) => {
          // The UPDATE takes the stream's row lock and reads its epoch in one
          // step. Holding that lock to commit is what makes the epoch check
          // atomic with the inserts: an open that would bump the epoch has to
          // wait until this commits or rolls back. The tick it writes is what
          // a conversation listing sorts by.
          const current = await client.query<{ epoch: string; destroyed: boolean }>(
            `UPDATE ${s}.streams SET updated = nextval('${s}.ticks')
             WHERE stream_key = $1
             RETURNING epoch, destroyed`,
            [key],
          )
          const row = current.rows[0]
          if (row === undefined) {
            throw new Error(`stream ${key} has no row, though a handle for it was opened`)
          }
          // Checked before the epoch, so a writer holding a handle from before
          // the deletion is told what actually happened, not that it lost a
          // race to a writer that does not exist.
          if (row.destroyed) throw new StreamDestroyedError(key)
          const currentEpoch = asInteger(row.epoch)
          if (currentEpoch !== epoch) throw new StaleEpochError(key, epoch, currentEpoch)

          // One statement for the whole batch. A duplicate `seq` fails it on
          // the primary key, and the rollback takes every row with it.
          await client.query(
            `INSERT INTO ${s}.records (stream_key, seq, bytes)
             SELECT $1, seq, bytes FROM unnest($2::bigint[], $3::bytea[]) AS batch (seq, bytes)`,
            [key, records.map((record) => record.seq), records.map((record) => record.bytes)],
          )

          const payload = `${last.seq} ${key}`
          if (Buffer.byteLength(payload) <= NOTIFY_PAYLOAD_LIMIT) {
            // Postgres holds the notification until this transaction commits,
            // and drops it on rollback. So a hint never names records that
            // are not durable.
            await client.query('SELECT pg_notify($1, $2)', [this.#names.channel, payload])
          }
        })
      },
      close: async () => {},
    }
  }

  /**
   * Opens the listening connection and subscribes it to the channel.
   *
   * A connection of its own, outside the pool, because `LISTEN` belongs to one
   * session and lasts as long as that session does. A pooled connection would
   * either be held forever, which shrinks the pool by one, or be handed back
   * still listening.
   */
  async #listen(): Promise<void> {
    const listener = new Client(this.pool.options)
    // A dropped connection is reported as an `error` event. With no handler
    // Node treats it as an uncaught exception and kills the process.
    listener.on('error', () => this.#lostListener(listener))
    listener.on('end', () => this.#lostListener(listener))
    listener.on('notification', (message) => this.#deliver(message))
    try {
      await listener.connect()
      // `LISTEN` takes a name, never a parameter, so the channel is quoted in place.
      await listener.query(`LISTEN ${escapeIdentifier(this.#names.channel)}`)
    } catch (error) {
      await listener.end().catch(() => {})
      throw error
    }
    if (this.#closed) {
      await listener.end().catch(() => {})
      return
    }
    this.#listener = listener
    this.#reconnectDelay = RECONNECT_FIRST_MS
  }

  /**
   * The listener died. Watchers keep their registrations and the driver tries
   * again with a growing wait.
   *
   * Nothing here is urgent. Every reader keeps a slow poll as a backstop, so
   * while the listener is down appends still arrive, just later.
   */
  #lostListener(listener: Client): void {
    if (this.#closed || this.#listener !== listener) return
    this.#listener = undefined
    listener.end().catch(() => {})
    this.#scheduleReconnect()
  }

  #scheduleReconnect(): void {
    if (this.#closed) return
    const delay = this.#reconnectDelay
    this.#reconnectDelay = Math.min(delay * 2, RECONNECT_CAP_MS)
    this.#reconnectTimer = setTimeout(() => {
      this.#listen().then(
        () => this.#catchUp(),
        () => this.#scheduleReconnect(),
      )
    }, delay)
    // The retry must never be the thing that keeps a process alive.
    this.#reconnectTimer.unref()
  }

  /**
   * After a new listener starts, wakes every watcher with its stream's tail.
   *
   * Notifications sent while no listener was connected are gone. One query
   * for every watched stream tells each watcher where its stream now reaches,
   * which covers whatever was missed. A failure here costs a reader the wait
   * until its next poll, the same as the gap itself did.
   */
  async #catchUp(): Promise<void> {
    const keys = [...this.#watchers.keys()]
    if (keys.length === 0) return
    try {
      const result = await this.pool.query<{ stream_key: string; tail: string }>(
        `SELECT stream_key, MAX(seq) AS tail FROM ${this.#s}.records
         WHERE stream_key = ANY($1::text[])
         GROUP BY stream_key`,
        [keys],
      )
      for (const row of result.rows) this.#fire(row.stream_key, asInteger(row.tail))
    } catch {
      // Nothing to do. The next poll finds what this would have reported.
    }
  }

  #deliver(message: Notification): void {
    if (message.channel !== this.#names.channel || message.payload === undefined) return
    const space = message.payload.indexOf(' ')
    if (space <= 0) return
    const tailSeq = Number(message.payload.slice(0, space))
    if (!Number.isSafeInteger(tailSeq)) return
    this.#fire(message.payload.slice(space + 1), tailSeq)
  }

  #fire(key: string, tailSeq: number): void {
    const watchers = this.#watchers.get(key)
    if (watchers === undefined) return
    for (const watcher of watchers) {
      if (!watcher.active) continue
      try {
        watcher.listener(tailSeq)
      } catch {
        // A listener that throws loses its own hint and nothing else. It runs
        // inside `pg`'s socket handler, where an exception would break the
        // connection for every other watcher.
      }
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

  /**
   * Runs `body` inside one transaction on one pooled connection.
   *
   * Postgres's default isolation, read committed, is what everything here is
   * written for: each statement sees what had committed when it started, and
   * the row locks above stop the interleavings that would matter.
   */
  async #transaction<T>(body: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await body(client)
      await client.query('COMMIT')
      client.release()
      return result
    } catch (error) {
      // A connection whose rollback failed is in an unknown state, so it is
      // closed instead of going back to the pool.
      await client.query('ROLLBACK').then(
        () => client.release(),
        (rollbackError: unknown) =>
          client.release(rollbackError instanceof Error ? rollbackError : true),
      )
      throw error
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('driver is closed')
  }
}

/**
 * Saves a reader's position through `queryable`, which may be the pool or a
 * connection inside an open transaction.
 *
 * A store that keeps its own rows in the same database calls this with its
 * transaction's connection, so its rows and the checkpoint that claims them
 * commit together. {@link PostgresDriver.saveCheckpoint} calls it with the
 * pool. Both write the same row the same way.
 *
 * Plain assignment, never a maximum. A rewind is how a projection gets
 * rebuilt, and the driver has no way to tell one from a mistake.
 *
 * @stable
 */
export async function saveCheckpointWith(
  queryable: Pick<PoolClient, 'query'>,
  schema: string,
  reader: string,
  stream: StreamId,
  seq: number,
): Promise<void> {
  if (reader.length === 0) {
    throw new TypeError('reader must be a non-empty string')
  }
  if (!Number.isInteger(seq) || seq < 0) {
    throw new RangeError(`seq must be a non-negative integer, got ${seq}`)
  }
  const s = schemaNames(schema).quoted
  await queryable.query(
    `INSERT INTO ${s}.checkpoints (reader, stream_key, seq, updated)
     VALUES ($1, $2, $3, nextval('${s}.ticks'))
     ON CONFLICT (reader, stream_key) DO UPDATE SET
       seq = excluded.seq,
       updated = excluded.updated`,
    [reader, streamKey(stream), seq],
  )
}

async function tailSeqOf(client: PoolClient, s: string, key: string): Promise<number> {
  const result = await client.query<{ tail: string | null }>(
    `SELECT MAX(seq) AS tail FROM ${s}.records WHERE stream_key = $1`,
    [key],
  )
  const tail = result.rows[0]?.tail
  return tail === null || tail === undefined ? 0 : asInteger(tail)
}

/**
 * `pg` returns `bigint` columns as strings, because a JavaScript number cannot
 * hold every 64-bit value. Every number stored here started as a JavaScript
 * integer, so converting back is exact, and the check catches the day one is
 * not.
 */
function asInteger(value: unknown): number {
  const number = typeof value === 'string' ? Number(value) : value
  if (typeof number === 'number' && Number.isSafeInteger(number)) return number
  throw new TypeError(`expected an integer column, got ${String(value)}`)
}

/**
 * `pg` returns `bytea` as a Node `Buffer`. A record is a plain `Uint8Array`
 * everywhere else, and a strict equality check tells the two apart, so the
 * bytes are copied into one. The copy also lets go of the larger pooled
 * memory a small `Buffer` can sit inside.
 */
function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value)
  throw new TypeError(`expected a bytea column, got ${typeof value}`)
}
