/**
 * The tables these stores add beside the Postgres driver's, and the helpers
 * every store shares.
 *
 * The tables are the SQLite family's, ported column for column, inside the
 * driver's own Postgres schema. Three things change, for the reasons the
 * driver gives for its own tables:
 *
 * - Text columns that anything sorts on use the `C` collation, which compares
 *   bytes. The usual default follows a human language and would order ids
 *   differently from SQLite.
 * - Where SQLite breaks a tie on its hidden `rowid`, these tables carry an
 *   `inserted` column the server numbers, which keeps its value when a row is
 *   overwritten in place, the way a `rowid` does.
 * - Postgres sorts an empty value last by default and SQLite sorts it first,
 *   so every query that orders on a column that can be empty says which.
 *
 * Unlike the SQLite family, these stores never write the driver's tables
 * directly. The one driver row they need, a reader's checkpoint, goes through
 * `saveCheckpointWith` from `@rrharvey/whorl-postgres`, the same function the
 * driver itself uses. So a change to the driver's tables cannot leave these
 * stores writing a stale shape, and they have no driver version to check.
 * Their own tables carry a version in `projection_meta`. A store migrates
 * older tables when it opens, and refuses tables a newer version wrote.
 */

import type { PostgresDriver } from '../index.js'
import { migrationsToRun, type SchemaMigration } from '@rrharvey/whorl/log/advanced'
import { escapeIdentifier, type Pool, type PoolClient } from 'pg'
import { readVersion, runStep, type MigrationConnection } from '../schema.js'

/**
 * Bumped whenever the tables below change shape, together with a new entry in
 * the store migrations that moves the tables from the old shape to the new
 * one. Opening a store runs the migrations older tables need.
 *
 * @stable
 */
export const STORE_SCHEMA_VERSION = 1

/**
 * The steps that bring older store tables up to {@link STORE_SCHEMA_VERSION},
 * one per version after the first. Empty while the tables still have their
 * first shape.
 */
const STORE_MIGRATIONS: readonly SchemaMigration<MigrationConnection>[] = []

/** A connection or a pool, either of which can run a query. */
export type Queryable = Pick<PoolClient, 'query'> | Pick<Pool, 'query'>

/**
 * Audit and metrics rows have the same shape. The columns are the ones a query
 * narrows on. Everything else about a record stays in its JSON, kept as text so
 * it reads back exactly as it was written.
 *
 * `label` is the audit record's event type, or the metrics row's kind.
 */
function recordTable(s: string, table: 'audit_records' | 'metrics_records'): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.${table} (
  reader       text COLLATE "C" NOT NULL,
  id           text COLLATE "C" NOT NULL,
  tenant       text COLLATE "C" NOT NULL,
  conversation text COLLATE "C" NOT NULL,
  run          text COLLATE "C",
  seq          bigint NOT NULL,
  ts           bigint NOT NULL,
  label        text COLLATE "C" NOT NULL,
  principal    text COLLATE "C" NOT NULL,
  record       text NOT NULL,
  inserted     bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (reader, id)
);

CREATE INDEX IF NOT EXISTS ${table}_by_conversation
  ON ${s}.${table} (reader, tenant, conversation);
`
}

/**
 * One event makes more than one score, so the key is that event plus the
 * scorer plus its version. The version is in the key so a re-score under a new
 * version lands beside the old one.
 *
 * `state`, `value` and `passed` are lifted out so a host can average in SQL. A
 * scorer that threw writes `state = 'failed'` and leaves `value` empty, so an
 * average never reads a broken scorer as a run that scored nothing.
 */
function evalTable(s: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.eval_records (
  reader         text COLLATE "C" NOT NULL,
  id             text COLLATE "C" NOT NULL,
  source_event   text COLLATE "C" NOT NULL,
  scorer         text COLLATE "C" NOT NULL,
  scorer_version integer NOT NULL,
  tenant         text COLLATE "C" NOT NULL,
  conversation   text COLLATE "C" NOT NULL,
  trace          text COLLATE "C" NOT NULL,
  run            text COLLATE "C" NOT NULL,
  parent_run     text COLLATE "C",
  run_kind       text COLLATE "C" NOT NULL,
  principal      text COLLATE "C" NOT NULL,
  seq            bigint NOT NULL,
  ts             bigint NOT NULL,
  state          text COLLATE "C" NOT NULL,
  value          double precision,
  passed         boolean,
  experiment     text COLLATE "C",
  case_ref       text COLLATE "C",
  variant        text COLLATE "C",
  trial_index    integer,
  record         text NOT NULL,
  inserted       bigint GENERATED ALWAYS AS IDENTITY,
  PRIMARY KEY (reader, source_event, scorer, scorer_version)
);

CREATE INDEX IF NOT EXISTS eval_records_by_conversation
  ON ${s}.eval_records (reader, tenant, conversation);

CREATE INDEX IF NOT EXISTS eval_records_by_id
  ON ${s}.eval_records (reader, id);

CREATE INDEX IF NOT EXISTS eval_records_by_experiment
  ON ${s}.eval_records (reader, experiment, variant, case_ref);
`
}

/**
 * A dataset is four tables, and none of them is a projection.
 *
 * `dataset_members` holds intervals: a case is in the dataset from the version
 * it was added at until the version it left at, so "the membership at version
 * N" is a query. `dataset_blobs` holds the bytes a case's copied content
 * points at, so a tombstone removes them in the same transaction as the row.
 */
function datasetTables(s: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.datasets (
  dataset text COLLATE "C" NOT NULL PRIMARY KEY,
  tenant  text COLLATE "C" NOT NULL,
  name    text,
  version integer NOT NULL,
  created bigint  NOT NULL
);

CREATE TABLE IF NOT EXISTS ${s}.dataset_cases (
  case_id             text COLLATE "C" NOT NULL PRIMARY KEY,
  dataset             text COLLATE "C" NOT NULL,
  tenant              text COLLATE "C" NOT NULL,
  source_tenant       text COLLATE "C" NOT NULL,
  source_conversation text COLLATE "C" NOT NULL,
  source_run          text COLLATE "C" NOT NULL,
  source_entry_node   text COLLATE "C" NOT NULL,
  captured_at         bigint NOT NULL,
  tombstoned_at       bigint,
  record              text NOT NULL
);

CREATE INDEX IF NOT EXISTS dataset_cases_by_source
  ON ${s}.dataset_cases (source_tenant, source_conversation);

CREATE UNIQUE INDEX IF NOT EXISTS dataset_cases_by_exchange
  ON ${s}.dataset_cases (dataset, source_run, source_entry_node);

CREATE TABLE IF NOT EXISTS ${s}.dataset_members (
  dataset            text COLLATE "C" NOT NULL,
  case_id            text COLLATE "C" NOT NULL,
  added_at_version   integer NOT NULL,
  removed_at_version integer,
  PRIMARY KEY (dataset, case_id)
);

CREATE TABLE IF NOT EXISTS ${s}.dataset_blobs (
  case_id text COLLATE "C" NOT NULL,
  hash    text COLLATE "C" NOT NULL,
  bytes   bytea NOT NULL,
  PRIMARY KEY (case_id, hash)
);
`
}

/** One row per version of an experiment, never rewritten. */
function experimentTable(s: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.experiments (
  experiment text COLLATE "C" NOT NULL,
  version    integer NOT NULL,
  tenant     text COLLATE "C" NOT NULL,
  dataset    text COLLATE "C" NOT NULL,
  declared   bigint NOT NULL,
  record     text NOT NULL,
  PRIMARY KEY (experiment, version)
);

CREATE INDEX IF NOT EXISTS experiments_by_tenant
  ON ${s}.experiments (tenant, experiment);
`
}

/** One row per run of an experiment, rewritten when the run stops. */
function executionTable(s: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.experiment_executions (
  experiment_ref text COLLATE "C" NOT NULL PRIMARY KEY,
  experiment     text COLLATE "C" NOT NULL,
  version        integer NOT NULL,
  tenant         text COLLATE "C" NOT NULL,
  state          text COLLATE "C" NOT NULL,
  started        bigint NOT NULL,
  ended          bigint,
  record         text NOT NULL,
  inserted       bigint GENERATED ALWAYS AS IDENTITY
);

CREATE INDEX IF NOT EXISTS experiment_executions_by_experiment
  ON ${s}.experiment_executions (experiment, started);
`
}

/**
 * The rows a host recorder writes, one per outside call a tool made. A row is
 * keyed on its conversation and its id, because the recorder writes each record
 * twice and the second write replaces the first, and because erasing a
 * conversation removes its rows by those two columns. `run` is lifted out of
 * the JSON because a reader asks for the rows of a set of runs.
 *
 * Adding this table left `STORE_SCHEMA_VERSION` where it was. A schema written
 * before it existed gains it the first time the store opens, and no other table
 * changed shape.
 */
function hostRecordTable(s: string): string {
  return `
CREATE TABLE IF NOT EXISTS ${s}.host_records (
  tenant       text COLLATE "C" NOT NULL,
  conversation text COLLATE "C" NOT NULL,
  id           text COLLATE "C" NOT NULL,
  run          text COLLATE "C" NOT NULL,
  record       text NOT NULL,
  PRIMARY KEY (tenant, conversation, id)
);

CREATE INDEX IF NOT EXISTS host_records_by_run
  ON ${s}.host_records (tenant, conversation, run);
`
}

export type StoreTable =
  | 'audit_records'
  | 'metrics_records'
  | 'eval_records'
  | 'dataset_cases'
  | 'experiments'
  | 'experiment_executions'
  | 'host_records'

const SCHEMAS: Readonly<Record<StoreTable, (s: string) => string>> = {
  audit_records: (s) => recordTable(s, 'audit_records'),
  metrics_records: (s) => recordTable(s, 'metrics_records'),
  eval_records: evalTable,
  dataset_cases: datasetTables,
  experiments: experimentTable,
  experiment_executions: executionTable,
  host_records: hostRecordTable,
}

/** The driver's schema, quoted for splicing into SQL. The driver checked the name. */
export function quotedSchema(driver: PostgresDriver): string {
  return escapeIdentifier(driver.schema)
}

/**
 * Makes sure the schema can hold one of these tables, and creates it.
 *
 * Safe to call more than once, and it is. Every store checks the same version,
 * and a host may open all of them against one schema. An advisory lock (a named
 * lock Postgres holds for whoever asks, with no table behind it) makes two
 * processes that start together take turns, because Postgres can fail one of
 * two identical `CREATE` statements even with `IF NOT EXISTS`.
 */
export async function prepareStoreSchema(driver: PostgresDriver, table: StoreTable): Promise<void> {
  await migrateStoreTables(driver, table, STORE_SCHEMA_VERSION, STORE_MIGRATIONS)
}

/**
 * Brings the store tables to `current`, creates `table`, and records the
 * version in `projection_meta`, all in one transaction. Runs the steps older
 * tables need before the `CREATE` statement, because `CREATE TABLE IF NOT
 * EXISTS` leaves an old table's shape alone. Refuses tables a newer version
 * wrote.
 *
 * @internal
 */
export async function migrateStoreTables(
  driver: PostgresDriver,
  table: StoreTable,
  current: number,
  migrations: readonly SchemaMigration<MigrationConnection>[],
): Promise<void> {
  const s = quotedSchema(driver)
  await transaction(driver.pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `whorl stores ${driver.schema}`,
    ])
    const where = `the store tables in schema ${driver.schema}`
    const found = await readVersion(client, `${s}.projection_meta`)
    if (found !== undefined) {
      for (const step of migrationsToRun(migrations, found, current, where)) {
        // Each step builds on the one before, so they run one at a time.
        // oxlint-disable-next-line eslint/no-await-in-loop
        await runStep(step, { client, quotedSchema: s }, where)
      }
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${s}.projection_meta (
        id      integer NOT NULL PRIMARY KEY CHECK (id = 1),
        version integer NOT NULL
      )`)
    await client.query(SCHEMAS[table](s))
    await client.query(
      `INSERT INTO ${s}.projection_meta (id, version) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET version = excluded.version`,
      [current],
    )
  })
}

/**
 * Runs `body` inside one transaction on one pooled connection.
 *
 * Postgres's default isolation, read committed, is what the stores are written
 * for: each statement sees what had committed when it started. A store that
 * reads a row and then writes it locks the row first, with `FOR UPDATE`, so a
 * second caller waits instead of reading the same stale value.
 */
export async function transaction<T>(
  pool: Pool,
  body: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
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

/**
 * Keeps the last of any rows that share a key.
 *
 * One `INSERT ... ON CONFLICT DO UPDATE` statement refuses to touch the same
 * row twice, and a batch written as one statement could otherwise hold two
 * rows with one key. The last one wins, which is what writing them one at a
 * time would leave.
 */
export function lastPerKey<T>(rows: readonly T[], key: (row: T) => string): T[] {
  const byKey = new Map<string, T>()
  for (const row of rows) {
    const k = key(row)
    byKey.delete(k)
    byKey.set(k, row)
  }
  return [...byKey.values()]
}

/** Checks a `limit` the way every store here does, before any SQL runs. */
export function checkLimit(limit: number | undefined): number | null {
  if (limit === undefined) return null
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError(`limit must be a positive integer, got ${limit}`)
  }
  return limit
}

/**
 * `pg` returns `bigint` columns, and counts, as strings, because a JavaScript
 * number cannot hold every 64-bit value. Everything stored here started as a
 * JavaScript number, so converting back is exact.
 */
export function asInteger(value: unknown): number {
  const number = typeof value === 'string' ? Number(value) : value
  if (typeof number === 'number' && Number.isSafeInteger(number)) return number
  throw new TypeError(`expected an integer column, got ${String(value)}`)
}

/**
 * `pg` returns `bytea` as a Node `Buffer`. Everywhere else bytes are a plain
 * `Uint8Array`, and a strict equality check tells the two apart, so they are
 * copied into one.
 */
export function asBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value)
  throw new TypeError(`expected a bytea column, got ${typeof value}`)
}
