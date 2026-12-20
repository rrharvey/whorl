/**
 * The tables the Postgres driver keeps, and the checks it runs before trusting
 * a database.
 *
 * The shape is the SQLite driver's, ported column for column: a `streams` row
 * per stream holding its epoch, a `records` table keyed by stream and `seq`,
 * reader positions in `checkpoints`, and content in `blobs`. A host that knows
 * one schema can read the other.
 *
 * Three things differ, each because many connections write at once here and
 * only one ever does in SQLite:
 *
 * - The ordering counter is a Postgres sequence. SQLite bumps one `meta` row,
 *   which is free when there is one writer. Here that row would make every
 *   append in the database wait for every other one to commit.
 * - Every text column that anything sorts or compares on uses the `C`
 *   collation, which compares bytes. The default collation on most servers
 *   follows a human language, ignores underscores at first, and would order
 *   `conv_a` and `conva` differently from SQLite and from JavaScript.
 * - Everything lives in one named schema, `whorl` unless the host says
 *   otherwise, so the tables sit beside a host's own in the same database
 *   without colliding with them.
 */

import { escapeIdentifier, type PoolClient } from 'pg'

/**
 * Bumped whenever the tables below change shape. The driver refuses a schema
 * written by a different version instead of failing later on a confusing SQL
 * error. Nothing is published, so there is no migration path: drop the schema
 * and let the driver rebuild it.
 *
 * @stable
 */
export const SCHEMA_VERSION = 1

/**
 * Where the tables go when the host does not name a schema.
 *
 * @internal
 */
export const DEFAULT_SCHEMA = 'whorl'

/**
 * Lowercase letters, digits and underscores, starting with a letter or an
 * underscore. That is the set Postgres accepts unquoted, so the name means the
 * same thing quoted or not.
 *
 * The cap is 56 characters because the notification channel is the schema
 * name plus `_append`, and Postgres truncates any name past 63 bytes. Two long
 * schema names that shared their first 63 bytes would otherwise share a
 * channel.
 */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,55}$/

/** A schema name the driver can build SQL around, quoted and ready to splice in. */
export interface SchemaNames {
  /** The bare name, as the host passed it. */
  readonly schema: string
  /** The quoted schema name, for prefixing a table: `${quoted}.streams`. */
  readonly quoted: string
  /** The notification channel the driver sends on and listens to. */
  readonly channel: string
}

export function schemaNames(schema: string): SchemaNames {
  if (!SCHEMA_NAME.test(schema)) {
    throw new RangeError(
      `schema must be lowercase letters, digits and underscores, at most 56 characters, starting with a letter or underscore; got ${JSON.stringify(schema)}`,
    )
  }
  return { schema, quoted: escapeIdentifier(schema), channel: `${schema}_append` }
}

/**
 * Every statement here is `IF NOT EXISTS`, so running it against a schema that
 * is already set up changes nothing.
 *
 * `created` and `updated` are ticks from the `ticks` sequence, never wall
 * clock. A clock can go backwards across a restore or between two servers, and
 * time orders nothing in this design. A display that wants a real date reads it
 * from the log.
 */
function schemaSql(s: string): string {
  return `
CREATE SCHEMA IF NOT EXISTS ${s};

CREATE TABLE IF NOT EXISTS ${s}.meta (
  id      integer NOT NULL PRIMARY KEY CHECK (id = 1),
  version integer NOT NULL
);

CREATE SEQUENCE IF NOT EXISTS ${s}.ticks;

-- The destroyed column is the tombstone. The row outlives its records, so a
-- writer that stalled before the deletion halts instead of appending to a
-- stream that would then look brand new.
CREATE TABLE IF NOT EXISTS ${s}.streams (
  stream_key   text COLLATE "C" NOT NULL PRIMARY KEY,
  tenant       text COLLATE "C" NOT NULL,
  conversation text COLLATE "C" NOT NULL,
  run          text COLLATE "C",
  principal    text COLLATE "C",
  epoch        bigint  NOT NULL,
  created      bigint  NOT NULL,
  updated      bigint  NOT NULL,
  destroyed    boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS streams_by_principal
  ON ${s}.streams (tenant, principal);

CREATE INDEX IF NOT EXISTS streams_by_conversation
  ON ${s}.streams (tenant, conversation);

-- A conversation that takes a run stream per model call grows without end, and
-- two queries ask about one conversation's streams constantly. Without these,
-- both read every stream the conversation has ever had. Listing the streams
-- created after a cursor walks the first, and an open takes a lock on the
-- lowest-keyed stream through the second.
CREATE INDEX IF NOT EXISTS streams_by_conversation_created
  ON ${s}.streams (tenant, conversation, created);

CREATE INDEX IF NOT EXISTS streams_by_conversation_key
  ON ${s}.streams (tenant, conversation, stream_key);

CREATE TABLE IF NOT EXISTS ${s}.records (
  stream_key text COLLATE "C" NOT NULL,
  seq        bigint NOT NULL,
  bytes      bytea  NOT NULL,
  PRIMARY KEY (stream_key, seq)
);

-- No foreign key to streams. A checkpoint outlives the stream it names, and
-- deletion has to see a stale row instead of having it vanish underneath.
CREATE TABLE IF NOT EXISTS ${s}.checkpoints (
  reader     text COLLATE "C" NOT NULL,
  stream_key text COLLATE "C" NOT NULL,
  seq        bigint NOT NULL,
  updated    bigint NOT NULL,
  PRIMARY KEY (reader, stream_key)
);

CREATE INDEX IF NOT EXISTS checkpoints_by_stream
  ON ${s}.checkpoints (stream_key);

-- Content kept out of the events that reference it. Keyed by conversation and
-- hash, so the same content written twice in one conversation is one row, and
-- two conversations holding the same content hold a row each. Deleting the
-- conversation's rows is the whole of blob collection.
CREATE TABLE IF NOT EXISTS ${s}.blobs (
  tenant       text COLLATE "C" NOT NULL,
  conversation text COLLATE "C" NOT NULL,
  hash         text COLLATE "C" NOT NULL,
  bytes        bytea NOT NULL,
  PRIMARY KEY (tenant, conversation, hash)
);
`
}

/**
 * Creates the schema if it is missing, and refuses one written by another
 * version.
 *
 * Two processes starting at once would both run the `CREATE` statements, and
 * Postgres can fail one of them on a duplicate catalog entry even with
 * `IF NOT EXISTS`. An advisory lock (a named lock Postgres holds for whoever
 * asks, with no table behind it) makes the second wait for the first. The lock
 * is keyed by the schema name, so two schemas never wait on each other.
 */
export async function prepareSchema(client: PoolClient, names: SchemaNames): Promise<void> {
  await client.query('BEGIN')
  try {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `whorl schema ${names.schema}`,
    ])
    await client.query(schemaSql(names.quoted))
    const found = await client.query<{ version: number }>(
      `SELECT version FROM ${names.quoted}.meta WHERE id = 1`,
    )
    const existing = found.rows[0]?.version
    if (existing === undefined) {
      await client.query(`INSERT INTO ${names.quoted}.meta (id, version) VALUES (1, $1)`, [
        SCHEMA_VERSION,
      ])
    } else if (existing !== SCHEMA_VERSION) {
      throw new Error(
        `schema ${names.schema} was written by schema version ${existing}, and this driver speaks ${SCHEMA_VERSION}. Drop it and let it rebuild.`,
      )
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

/**
 * Refuses a server that would let a commit return before it reaches the disk.
 *
 * `append` promises the records are durable when it returns, and on Postgres
 * that promise is only as good as two settings. `fsync = off` stops the server
 * from flushing anything. `synchronous_commit = off` lets a commit report
 * success before its write-ahead log entry is flushed. Either one turns a
 * crash into lost records the writer was told were safe, so the driver checks
 * both up front instead of passing every test and failing in a power loss.
 */
export async function assertDurable(client: PoolClient): Promise<void> {
  const result = await client.query<{ fsync: string; synchronous_commit: string }>(
    `SELECT current_setting('fsync') AS fsync,
            current_setting('synchronous_commit') AS synchronous_commit`,
  )
  const settings = result.rows[0]
  if (settings?.fsync === 'off') {
    throw new Error(
      'this Postgres server runs with fsync = off, so a commit never reaches the disk. The driver refuses it.',
    )
  }
  if (settings?.synchronous_commit === 'off') {
    throw new Error(
      'this connection runs with synchronous_commit = off, so a commit can return before it is durable. The driver refuses it.',
    )
  }
}
