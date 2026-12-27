/**
 * The reference storage driver, on `node:sqlite`.
 *
 * Node 24 ships it built in, so the framework keeps its zero-dependency
 * posture. It also gives real transactions and an atomic compare-and-set for
 * the writer epoch, so gapless-prefix and stale-epoch rejection lean on
 * SQLite's durability rather than on hand-rolled framing.
 *
 * Every stream lives in one database, not split into separate files per
 * conversation. That choice comes from needing cross-conversation reads:
 * metrics and eval scorers both query across conversations, and
 * keeping everything in one file lets those queries be plain SQL instead of
 * scanning many files. The `tenant`, `conversation`, and `run` columns on
 * `streams` exist for exactly those queries. This does not reverse per-run
 * streams. Sequence spaces, epochs, and barrier placement all stay per-run,
 * and only the physical fsync is shared.
 *
 * Scope: single-user development and test. One corrupt file loses every
 * conversation, and deleting a conversation is a `DELETE` sweep rather than an
 * `unlink`. A host that needs a different blast radius writes another driver.
 */

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  conversationId,
  runId,
  tenantId,
  type ConversationId,
  type TenantId,
} from '../events/index.js'
import {
  DestroyRacedError,
  StaleEpochError,
  StreamDestroyedError,
  type AppendHandle,
  type BlobRecord,
  type Checkpoint,
  type ConversationQuery,
  type ConversationScope,
  type OpenOptions,
  type LogRecord,
  type OpenedStream,
  type RecentConversation,
  type RecentConversationsQuery,
  type StorageDriver,
  type StreamId,
  type VerifiedTail,
} from '../log/index.js'
import { blobHash, blobUri } from '../log/driver.js'
import { migrationsToRun, type SchemaMigration } from '../log/migration.js'
import { streamKey } from '../log/stream.js'

/**
 * Where a host's log lives unless it says otherwise.
 *
 * @advanced
 */
export const DEFAULT_DATABASE_PATH = 'data/whorl.db'

/**
 * Settings for {@link SqliteDriver}.
 *
 * @stable
 */
export interface SqliteDriverOptions {
  /** A file path, or `:memory:` for tests. Defaults to {@link DEFAULT_DATABASE_PATH}. */
  readonly path?: string
}

/**
 * Bumped whenever the tables below change shape, together with a new entry in
 * {@link MIGRATIONS} that moves a file from the old shape to the new one. The
 * number is kept in `PRAGMA user_version`.
 */
const SCHEMA_VERSION = 1

/**
 * The steps that bring an older file up to {@link SCHEMA_VERSION}, one per
 * version after the first. Empty while the tables still have their first shape.
 */
const MIGRATIONS: readonly SchemaMigration<DatabaseSync>[] = []

/**
 * `created` and `updated` are ticks from `meta`, not wall clock. A clock can go
 * backwards across a restore or a skew, and the design is emphatic that time
 * never orders anything — `seq` does. These order streams, and the log supplies
 * real timestamps when a display needs one.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  id   INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  tick INTEGER NOT NULL
) STRICT;

INSERT OR IGNORE INTO meta (id, tick) VALUES (1, 0);

-- The destroyed column is the tombstone. The row outlives its records so a
-- writer that was stalled since before the deletion halts instead of appending
-- to a stream that would then look brand new.
CREATE TABLE IF NOT EXISTS streams (
  stream_key   TEXT    NOT NULL PRIMARY KEY,
  tenant       TEXT    NOT NULL,
  conversation TEXT    NOT NULL,
  run          TEXT,
  principal    TEXT,
  epoch        INTEGER NOT NULL,
  created      INTEGER NOT NULL,
  updated      INTEGER NOT NULL,
  destroyed    INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX IF NOT EXISTS streams_by_principal
  ON streams (tenant, principal);

CREATE INDEX IF NOT EXISTS streams_by_conversation
  ON streams (tenant, conversation);

-- Listing the streams created after a cursor walks this one, so a conversation
-- that takes a run stream per model call is not read whole on every look.
CREATE INDEX IF NOT EXISTS streams_by_conversation_created
  ON streams (tenant, conversation, created);

-- Opening a stream asks whether any stream of its conversation was destroyed.
-- Almost none ever is, so this holds only those rows and the answer is a lookup.
CREATE INDEX IF NOT EXISTS streams_destroyed
  ON streams (tenant, conversation) WHERE destroyed = 1;

CREATE TABLE IF NOT EXISTS records (
  stream_key TEXT    NOT NULL,
  seq        INTEGER NOT NULL,
  bytes      BLOB    NOT NULL,
  PRIMARY KEY (stream_key, seq)
) STRICT;

-- No foreign key to streams. A checkpoint outlives the stream it names, and
-- deletion has to see a stale row rather than have it vanish underneath.
CREATE TABLE IF NOT EXISTS checkpoints (
  reader     TEXT    NOT NULL,
  stream_key TEXT    NOT NULL,
  seq        INTEGER NOT NULL,
  updated    INTEGER NOT NULL,
  PRIMARY KEY (reader, stream_key)
) STRICT;

CREATE INDEX IF NOT EXISTS checkpoints_by_stream
  ON checkpoints (stream_key);

-- Content kept out of the events that reference it. Keyed by conversation and
-- hash, so the same content written twice in one conversation is one row, and
-- two conversations holding the same content hold a row each. Deleting the
-- conversation's rows is the whole of blob collection.
CREATE TABLE IF NOT EXISTS blobs (
  tenant       TEXT NOT NULL,
  conversation TEXT NOT NULL,
  hash         TEXT NOT NULL,
  bytes        BLOB NOT NULL,
  PRIMARY KEY (tenant, conversation, hash)
) STRICT;
`

/** How long a statement waits for another process to let go of the file. */
const BUSY_TIMEOUT_MS = 5000
/** SQLite's result code for a file another connection has locked. */
const SQLITE_BUSY = 5
const WAL_RETRY_MS = 10

/**
 * Switches the file to WAL, waiting while another process has it locked.
 *
 * SQLite ignores the connection's timeout for this one statement on a file that
 * is not in WAL yet. Two processes that create a database together would
 * otherwise race, and one would fail to start.
 */
function useWriteAheadLog(database: DatabaseSync): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS
  for (;;) {
    try {
      database.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) throw error
      // The constructor is synchronous, so the wait has to be too.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAL_RETRY_MS)
    }
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && 'errcode' in error && error.errcode === SQLITE_BUSY
}

/**
 * A storage driver that keeps the log in one SQLite file.
 *
 * @stable
 */
export class SqliteDriver implements StorageDriver {
  /**
   * The open database.
   *
   * Exposed so a reader can query across conversations, which is why one
   * database was chosen. Writing through it bypasses the epoch check, so don't.
   */
  readonly database: DatabaseSync
  // `watch` is deliberately not implemented. SQLite's change hooks only fire
  // for writes made through this same connection, so a watch here could only
  // repeat what the in-process notifier already says and would reveal nothing
  // about another process. Readers on this driver rely on the notifier and
  // the backstop poll instead.
  #closed = false

  constructor(options: SqliteDriverOptions = {}) {
    const path = options.path ?? DEFAULT_DATABASE_PATH
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true })
    }
    // Another process may have the file open, such as `whorl-dev` watching the
    // log an app writes. SQLite lets one of them write at a time, so the other
    // waits its turn here. Without the timeout it would fail at once with
    // "database is locked".
    this.database = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS })
    // WAL so a reader never blocks the writer. FULL so a commit is a real
    // fsync, which is the whole durability contract.
    useWriteAheadLog(this.database)
    this.database.exec('PRAGMA synchronous = FULL')
    this.database.exec('PRAGMA foreign_keys = ON')

    migrateSqliteSchema(this.database, path, SCHEMA_VERSION, MIGRATIONS)
  }

  // Every method here is `async` even though `node:sqlite` is synchronous. The
  // interface promises a rejected promise on failure, and a synchronous throw
  // from a method typed as returning one would skip every caller's `catch`.
  async open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    this.#assertOpen()
    const key = streamKey(stream)

    // One transaction, because resume needs the epoch and the tail consistent
    // with each other. Bumping and reading separately leaves a race.
    const epoch = this.#transaction(() => {
      this.#assertNotDestroyed(key)
      // A stream that does not exist yet has no tombstone of its own, so the
      // conversation's other streams answer for it. Without this, a run opened
      // after an erasure would put records back into the erased conversation.
      if (this.#isDestroyed({ tenantId: stream.tenantId, conversationId: stream.conversationId })) {
        throw new StreamDestroyedError(key)
      }
      const tick = this.#tick()
      const bumped = this.database
        .prepare(
          // COALESCE keeps the principal from the first open. Resuming a
          // conversation must not rewrite who started it.
          `INSERT INTO streams
             (stream_key, tenant, conversation, run, principal, epoch, created, updated)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)
           ON CONFLICT (stream_key) DO UPDATE SET
             epoch = epoch + 1,
             principal = COALESCE(streams.principal, excluded.principal)
           RETURNING epoch`,
        )
        .get(
          key,
          stream.tenantId,
          stream.conversationId,
          stream.scope === 'run' ? stream.runId : null,
          options.principal ?? null,
          tick,
          tick,
        )
      return asInteger(bumped?.['epoch'])
    })

    return { handle: this.#handle(key, epoch), tailSeq: this.#tailSeq(key) }
  }

  async read(stream: StreamId, fromSeq: number, limit: number): Promise<readonly LogRecord[]> {
    this.#assertOpen()
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError(`limit must be a positive integer, got ${limit}`)
    }
    const rows = this.database
      .prepare(
        'SELECT seq, bytes FROM records WHERE stream_key = ? AND seq >= ? ORDER BY seq LIMIT ?',
      )
      .all(streamKey(stream), fromSeq, limit)

    return rows.map((row) => ({ seq: asInteger(row['seq']), bytes: asBytes(row['bytes']) }))
  }

  async listStreams(
    scope: ConversationScope,
    options: { readonly after?: StreamId } = {},
  ): Promise<readonly StreamId[]> {
    this.#assertOpen()
    // The cursor's creation tick, or nothing when the driver does not hold it
    // live, which asks for the whole list.
    const cursor =
      options.after === undefined
        ? undefined
        : this.database
            .prepare('SELECT created FROM streams WHERE stream_key = ? AND destroyed = 0')
            .get(streamKey(options.after))
    // From `streams`, not `records`, so a run that opened and then died before
    // its first append is still here. Those are the ones recovery cares about.
    const rows = this.database
      .prepare(
        `SELECT tenant, conversation, run FROM streams
         WHERE tenant = ? AND conversation = ? AND destroyed = 0 AND created > ?
         ORDER BY created`,
      )
      .all(
        scope.tenantId,
        scope.conversationId,
        cursor === undefined ? -1 : asInteger(cursor['created']),
      )

    return rows.map((row) => {
      const tenant = tenantId(asText(row['tenant']))
      const conversation = conversationId(asText(row['conversation']))
      const run = row['run']
      return run === null || run === undefined
        ? { scope: 'conversation', tenantId: tenant, conversationId: conversation }
        : {
            scope: 'run',
            tenantId: tenant,
            conversationId: conversation,
            runId: runId(asText(run)),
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

    // `SUM(principal = ?) > 0` is the "any stream, not just the first" rule: a
    // conversation two people worked on is findable by both. Activity is the
    // newest tick across all its streams, so a conversation sorts by its runs,
    // not only by its own stream.
    //
    // The cursor sits in WHERE, not HAVING, because `conversation` is the
    // grouping key: filtering there drops the rows before they are grouped, so
    // page 50 of a walk costs what page 1 does. In HAVING it would re-group the
    // whole tenant on every page and throw all but a page of it away.
    const rows = this.database
      .prepare(
        `SELECT conversation, MAX(updated) AS activity
         FROM streams
         WHERE tenant = ? AND destroyed = 0 AND (?4 IS NULL OR conversation > ?4)
         GROUP BY conversation
         HAVING ?2 IS NULL OR SUM(principal = ?2) > 0
         ORDER BY ${byId ? 'conversation' : 'activity DESC, conversation'}
         LIMIT ?3`,
      )
      .all(query.tenantId, query.principal ?? null, limit, query.after ?? null)

    return rows.map((row) => conversationId(asText(row['conversation'])))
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
    const rows = this.database
      .prepare(
        `SELECT conversation, MAX(updated) AS activity
         FROM streams
         WHERE tenant = ? AND destroyed = 0
         GROUP BY conversation
         HAVING (?2 IS NULL OR SUM(principal = ?2) > 0) AND (?4 IS NULL OR MAX(updated) < ?4)
         ORDER BY activity DESC
         LIMIT ?3`,
      )
      .all(query.tenantId, query.principal ?? null, limit, query.before ?? null)

    return rows.map((row) => ({
      conversationId: conversationId(asText(row['conversation'])),
      activity: asInteger(row['activity']),
    }))
  }

  async listTenants(): Promise<readonly TenantId[]> {
    this.#assertOpen()
    // From `streams` again, so a tenant appears the moment it opens anything.
    // Waiting for a record would hide a tenant whose first run died early.
    const rows = this.database
      .prepare('SELECT DISTINCT tenant FROM streams WHERE destroyed = 0 ORDER BY tenant')
      .all()
    return rows.map((row) => tenantId(asText(row['tenant'])))
  }

  async loadCheckpoint(reader: string, stream: StreamId): Promise<number> {
    this.#assertOpen()
    const row = this.database
      .prepare('SELECT seq FROM checkpoints WHERE reader = ? AND stream_key = ?')
      .get(reader, streamKey(stream))
    return row === undefined ? 0 : asInteger(row['seq'])
  }

  async saveCheckpoint(reader: string, stream: StreamId, seq: number): Promise<void> {
    this.#assertOpen()
    if (reader.length === 0) {
      throw new TypeError('reader must be a non-empty string')
    }
    if (!Number.isInteger(seq) || seq < 0) {
      throw new RangeError(`seq must be a non-negative integer, got ${seq}`)
    }

    // Plain assignment, not MAX. A rewind is how a projection gets rebuilt, and
    // the driver has no way to tell one from a mistake.
    this.#transaction(() => {
      this.database
        .prepare(
          `INSERT INTO checkpoints (reader, stream_key, seq, updated)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (reader, stream_key) DO UPDATE SET
             seq = excluded.seq,
             updated = excluded.updated`,
        )
        .run(reader, streamKey(stream), seq, this.#tick())
    })
  }

  async listCheckpoints(stream: StreamId): Promise<readonly Checkpoint[]> {
    this.#assertOpen()
    const rows = this.database
      .prepare('SELECT reader, seq FROM checkpoints WHERE stream_key = ? ORDER BY reader')
      .all(streamKey(stream))

    return rows.map((row) => ({
      reader: asText(row['reader']),
      stream,
      seq: asInteger(row['seq']),
    }))
  }

  async putBlob(scope: ConversationScope, blob: BlobRecord): Promise<string> {
    this.#assertOpen()
    if (this.#isDestroyed(scope)) {
      // The conversation's own stream key names the conversation, which is what
      // was destroyed. There is no stream behind a blob to name instead.
      throw new StreamDestroyedError(streamKey({ scope: 'conversation', ...scope }))
    }
    // `OR IGNORE` on the content-addressed key, so writing the same content
    // twice is one row and the second write is not an error. Two callers
    // racing on the same content both get the address they asked for.
    this.database
      .prepare(
        'INSERT OR IGNORE INTO blobs (tenant, conversation, hash, bytes) VALUES (?, ?, ?, ?)',
      )
      .run(scope.tenantId, scope.conversationId, blob.hash, blob.bytes)
    return blobUri(blob.hash)
  }

  async readBlob(scope: ConversationScope, uri: string): Promise<Uint8Array | undefined> {
    this.#assertOpen()
    const hash = blobHash(uri)
    if (hash === undefined) return undefined
    const row = this.database
      .prepare('SELECT bytes FROM blobs WHERE tenant = ? AND conversation = ? AND hash = ?')
      .get(scope.tenantId, scope.conversationId, hash)
    return row === undefined ? undefined : asBytes(row['bytes'])
  }

  /**
   * Whether this conversation has been destroyed, which the tombstone on any
   * one of its streams says. A conversation with no streams at all has not
   * been destroyed — it has not been started.
   */
  #isDestroyed(scope: ConversationScope): boolean {
    const row = this.database
      .prepare(
        `SELECT 1 FROM streams
         WHERE tenant = ? AND conversation = ? AND destroyed = 1
         LIMIT 1`,
      )
      .get(scope.tenantId, scope.conversationId)
    return row !== undefined
  }

  async destroyConversation(
    scope: ConversationScope,
    verified: readonly VerifiedTail[],
  ): Promise<void> {
    this.#assertOpen()
    const promised = new Map(verified.map((one) => [streamKey(one.stream), one.tailSeq]))

    // One transaction, so a conversation is never half destroyed. Records,
    // checkpoints, and the tombstones all land together or none of them do.
    this.#transaction(() => {
      const live = this.database
        .prepare(
          `SELECT stream_key FROM streams
           WHERE tenant = ? AND conversation = ? AND destroyed = 0`,
        )
        .all(scope.tenantId, scope.conversationId)
        .map((row) => asText(row['stream_key']))

      // Compare-and-set against what the gate measured. A stream that grew, or
      // one that was not there when the gate looked, means the gate was
      // computed against a conversation that has changed since — so nothing is
      // removed and the caller runs it again.
      for (const key of live) {
        const actual = this.#tailSeq(key)
        const claimed = promised.get(key)
        if (claimed !== actual) {
          throw new DestroyRacedError(key, claimed, actual)
        }
      }

      // The blob namespace goes in the same transaction as the records. This is
      // the whole of blob collection — see `putBlob`.
      this.database
        .prepare('DELETE FROM blobs WHERE tenant = ? AND conversation = ?')
        .run(scope.tenantId, scope.conversationId)

      const removeRecords = this.database.prepare('DELETE FROM records WHERE stream_key = ?')
      const removeCheckpoints = this.database.prepare(
        'DELETE FROM checkpoints WHERE stream_key = ?',
      )
      // The principal goes with the content. It is a stand-in id, not a
      // name, but a tombstone that keeps it still links a person to a
      // conversation that was erased, and nothing left here needs it.
      const tombstone = this.database.prepare(
        'UPDATE streams SET destroyed = 1, principal = NULL, updated = ? WHERE stream_key = ?',
      )
      const tick = this.#tick()
      for (const key of live) {
        removeRecords.run(key)
        removeCheckpoints.run(key)
        tombstone.run(tick, key)
      }
    })
  }

  async close(): Promise<void> {
    if (!this.#closed) {
      this.#closed = true
      this.database.close()
    }
  }

  #handle(key: string, epoch: number): AppendHandle {
    return {
      epoch,
      append: async (records) => {
        this.#assertOpen()
        if (records.length === 0) return

        // The epoch check and the inserts sit in one transaction, so a
        // mismatch rolls the whole batch back and a zombie writes nothing.
        this.#transaction(() => {
          // Checked before the epoch, so a writer holding a handle from before
          // the deletion is told what actually happened rather than being told
          // it lost a race to a writer that does not exist.
          this.#assertNotDestroyed(key)
          const current = asInteger(
            this.database.prepare('SELECT epoch FROM streams WHERE stream_key = ?').get(key)?.[
              'epoch'
            ],
          )
          if (current !== epoch) {
            throw new StaleEpochError(key, epoch, current)
          }
          const insert = this.database.prepare(
            'INSERT INTO records (stream_key, seq, bytes) VALUES (?, ?, ?)',
          )
          for (const record of records) {
            insert.run(key, record.seq, record.bytes)
          }
          // One extra statement per batch, not per record, so a conversation
          // list can sort by recent activity without opening any stream.
          this.database
            .prepare('UPDATE streams SET updated = ? WHERE stream_key = ?')
            .run(this.#tick(), key)
        })
      },
      close: async () => {},
    }
  }

  /**
   * The next value of the monotonic counter. Call inside a transaction, so the
   * bump rolls back with whatever it was ordering.
   */
  #tick(): number {
    const row = this.database.prepare('UPDATE meta SET tick = tick + 1 RETURNING tick').get()
    return asInteger(row?.['tick'])
  }

  #tailSeq(key: string): number {
    const row = this.database
      .prepare('SELECT MAX(seq) AS tail FROM records WHERE stream_key = ?')
      .get(key)
    const tail = row?.['tail']
    return tail === null || tail === undefined ? 0 : asInteger(tail)
  }

  /**
   * `node:sqlite` is synchronous and JS is single-threaded, so no second
   * operation can begin while one of these is open. IMMEDIATE takes the write
   * lock up front rather than failing on upgrade partway through.
   */
  #transaction<T>(body: () => T): T {
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const result = body()
      this.database.exec('COMMIT')
      return result
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('driver is closed')
  }

  #assertNotDestroyed(key: string): void {
    const row = this.database.prepare('SELECT destroyed FROM streams WHERE stream_key = ?').get(key)
    if (row !== undefined && asInteger(row['destroyed']) === 1) {
      throw new StreamDestroyedError(key)
    }
  }
}

/**
 * Brings the file to `current`: creates the tables in a new file, or runs the
 * migrations an older file needs, in one write transaction that also sets
 * `PRAGMA user_version`. A crash partway leaves the file at the version it
 * started from. Refuses a file written by a newer schema.
 *
 * @internal
 */
export function migrateSqliteSchema(
  database: DatabaseSync,
  path: string,
  current: number,
  migrations: readonly SchemaMigration<DatabaseSync>[],
): void {
  database.exec('BEGIN IMMEDIATE')
  try {
    const found = asInteger(database.prepare('PRAGMA user_version').get()?.['user_version'])
    if (found !== 0) {
      for (const step of migrationsToRun(migrations, found, current, path)) {
        runStep(database, path, step)
      }
    }
    database.exec(SCHEMA)
    database.exec(`PRAGMA user_version = ${current}`)
    database.exec('COMMIT')
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

function runStep(database: DatabaseSync, path: string, step: SchemaMigration<DatabaseSync>): void {
  try {
    const result = step.up(database)
    if (result instanceof Promise) {
      throw new Error('a SQLite migration must finish synchronously, as node:sqlite does')
    }
  } catch (error) {
    throw new Error(
      `${path}: the migration to schema version ${step.version} (${step.description}) failed`,
      { cause: error },
    )
  }
  database.exec(`PRAGMA user_version = ${step.version}`)
}

function asInteger(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  throw new TypeError(`expected an integer column, got ${typeof value}`)
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  throw new TypeError(`expected a text column, got ${typeof value}`)
}

function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  throw new TypeError(`expected a blob column, got ${typeof value}`)
}
