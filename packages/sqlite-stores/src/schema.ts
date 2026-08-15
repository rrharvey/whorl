/**
 * The tables these stores add, and the checks that keep them honest about
 * living in a file somebody else owns.
 *
 * Two version numbers matter here and they are not the same one. `PRAGMA
 * user_version` belongs to the driver, and these stores only ever read it: they
 * write the driver's own `checkpoints` and `meta` rows, so a driver that changed
 * the shape of either would break them quietly. Refusing a number this package
 * has not been checked against turns that into an error at startup instead.
 * Their own tables carry a separate version in a table they own, because the
 * driver has already claimed the one `PRAGMA` slot.
 *
 * Audit, metrics, and scores get a table each rather than one table with a
 * column saying which. They are kept for different lengths of time — an audit
 * trail outlives the conversation it describes, metrics rows are operational,
 * and a score is kept for as long as somebody is still comparing against it — so
 * keeping one and dropping another should be dropping a table, not sweeping rows
 * out of a shared one.
 */

import type { DatabaseSync } from 'node:sqlite'
import { streamKey, type StreamId } from '@rharvey/whorl-log'

/**
 * Bumped whenever the tables below change shape. Nothing is published, so there
 * is no migration path: delete the development database and let it rebuild.
 */
export const STORE_SCHEMA_VERSION = 3

/**
 * The driver schema versions these tables have been checked to sit beside.
 *
 * Bumping `SCHEMA_VERSION` in `@rharvey/whorl-sqlite` should mean coming back
 * here, looking at `checkpoints` and `meta`, and adding the new number once
 * those two still line up with what {@link writeCheckpointRow} writes.
 *
 * One number, not a growing list: the driver has no migration path, so a
 * database at an older version is one the driver itself refuses to open, and
 * these stores would never be handed it. Version 4 added the `blobs` table and
 * left `checkpoints` and `meta` alone.
 */
const KNOWN_DRIVER_VERSIONS: readonly number[] = [4]

/**
 * The audit and metrics tables have the same shape. The columns are the ones a
 * query here narrows on; everything else about a record stays in its JSON,
 * because these stores are for one machine's development and test and a column
 * per field would buy indexes nothing queries on.
 *
 * `label` is the audit record's event type, or the metrics row's kind.
 */
const AUDIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_records (
  reader       TEXT    NOT NULL,
  id           TEXT    NOT NULL,
  tenant       TEXT    NOT NULL,
  conversation TEXT    NOT NULL,
  run          TEXT,
  seq          INTEGER NOT NULL,
  ts           INTEGER NOT NULL,
  label        TEXT    NOT NULL,
  principal    TEXT    NOT NULL,
  record       TEXT    NOT NULL,
  PRIMARY KEY (reader, id)
) STRICT;

CREATE INDEX IF NOT EXISTS audit_records_by_conversation
  ON audit_records (reader, tenant, conversation);
`

const METRICS_SCHEMA = `
CREATE TABLE IF NOT EXISTS metrics_records (
  reader       TEXT    NOT NULL,
  id           TEXT    NOT NULL,
  tenant       TEXT    NOT NULL,
  conversation TEXT    NOT NULL,
  run          TEXT,
  seq          INTEGER NOT NULL,
  ts           INTEGER NOT NULL,
  label        TEXT    NOT NULL,
  principal    TEXT    NOT NULL,
  record       TEXT    NOT NULL,
  PRIMARY KEY (reader, id)
) STRICT;

CREATE INDEX IF NOT EXISTS metrics_records_by_conversation
  ON metrics_records (reader, tenant, conversation);
`

/**
 * Scores are shaped differently from the other two, because one event makes more
 * than one of them. A run's closing event is handed to every scorer, so the key
 * is that event plus the scorer plus the scorer's version — and the version is
 * in the key so that re-scoring under a new version lands beside the old score
 * instead of on top of it. `id` is those same three as one string, which is what
 * a caller looks a row up by.
 *
 * `state`, `value`, and `passed` are lifted out of the JSON so that a host can
 * average in SQL. A scorer that threw writes `state = 'failed'` and leaves
 * `value` empty rather than writing a zero, because an average must not read a
 * scorer that broke as a run that scored nothing.
 */
const EVAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS eval_records (
  reader         TEXT    NOT NULL,
  id             TEXT    NOT NULL,
  source_event   TEXT    NOT NULL,
  scorer         TEXT    NOT NULL,
  scorer_version INTEGER NOT NULL,
  tenant         TEXT    NOT NULL,
  conversation   TEXT    NOT NULL,
  trace          TEXT    NOT NULL,
  run            TEXT    NOT NULL,
  parent_run     TEXT,
  run_kind       TEXT    NOT NULL,
  principal      TEXT    NOT NULL,
  seq            INTEGER NOT NULL,
  ts             INTEGER NOT NULL,
  state          TEXT    NOT NULL,
  value          REAL,
  passed         INTEGER,
  experiment     TEXT,
  record         TEXT    NOT NULL,
  PRIMARY KEY (reader, source_event, scorer, scorer_version)
) STRICT;

CREATE INDEX IF NOT EXISTS eval_records_by_conversation
  ON eval_records (reader, tenant, conversation);

CREATE INDEX IF NOT EXISTS eval_records_by_id
  ON eval_records (reader, id);
`

/**
 * A dataset is three tables, and none of them is a projection.
 *
 * `dataset_cases` holds one row per case, with the case itself as JSON and the
 * few fields anything looks a case up by lifted into columns. The source tenant
 * and conversation are one of those, and indexed, because "which cases were
 * copied from this conversation" is the question a sweep for erased sources
 * asks and it must not mean reading every case.
 *
 * `dataset_members` is intervals rather than a snapshot per version: a case is
 * in the dataset from the version it was added at until the version it left at.
 * That makes "the membership at version N" a query, which is what a score row
 * needs to stay interpretable, and a change one row instead of a copy.
 *
 * `dataset_blobs` holds the bytes a case's copied content points at, keyed by
 * the case and the content hash. They live here rather than in a conversation
 * of the case's own on purpose: destroying a conversation runs through the
 * deletion gate, and a dataset obliged to erase a case must not be able to be
 * held up by a reader that is behind. Here the row and its bytes go in one
 * transaction with nothing in front of it.
 */
const DATASET_SCHEMA = `
CREATE TABLE IF NOT EXISTS datasets (
  dataset    TEXT    NOT NULL PRIMARY KEY,
  tenant     TEXT    NOT NULL,
  name       TEXT,
  version    INTEGER NOT NULL,
  created    INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS dataset_cases (
  case_id             TEXT    NOT NULL PRIMARY KEY,
  dataset             TEXT    NOT NULL,
  tenant              TEXT    NOT NULL,
  source_tenant       TEXT    NOT NULL,
  source_conversation TEXT    NOT NULL,
  source_run          TEXT    NOT NULL,
  source_entry_node   TEXT    NOT NULL,
  captured_at         INTEGER NOT NULL,
  tombstoned_at       INTEGER,
  record              TEXT    NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS dataset_cases_by_source
  ON dataset_cases (source_tenant, source_conversation);

CREATE UNIQUE INDEX IF NOT EXISTS dataset_cases_by_exchange
  ON dataset_cases (dataset, source_run, source_entry_node);

CREATE TABLE IF NOT EXISTS dataset_members (
  dataset            TEXT    NOT NULL,
  case_id            TEXT    NOT NULL,
  added_at_version   INTEGER NOT NULL,
  removed_at_version INTEGER,
  PRIMARY KEY (dataset, case_id)
) STRICT;

CREATE TABLE IF NOT EXISTS dataset_blobs (
  case_id TEXT NOT NULL,
  hash    TEXT NOT NULL,
  bytes   BLOB NOT NULL,
  PRIMARY KEY (case_id, hash)
) STRICT;
`

export type StoreTable = 'audit_records' | 'metrics_records' | 'eval_records' | 'dataset_cases'

const SCHEMAS: Readonly<Record<StoreTable, string>> = {
  audit_records: AUDIT_SCHEMA,
  metrics_records: METRICS_SCHEMA,
  eval_records: EVAL_SCHEMA,
  dataset_cases: DATASET_SCHEMA,
}

/**
 * Makes sure the database can hold one of these tables, and creates it.
 *
 * Safe to call more than once, and it is — every store checks the same two
 * versions, and a host may open all of them against one file.
 */
export function prepareStoreSchema(database: DatabaseSync, table: StoreTable): void {
  assertDriverVersion(database)
  assertStoreVersion(database)
  database.exec(SCHEMAS[table])
  database
    .prepare('INSERT OR REPLACE INTO projection_meta (id, version) VALUES (1, ?)')
    .run(STORE_SCHEMA_VERSION)
}

function assertDriverVersion(database: DatabaseSync): void {
  const version = asInteger(database.prepare('PRAGMA user_version').get()?.['user_version'])
  if (!KNOWN_DRIVER_VERSIONS.includes(version)) {
    throw new Error(
      `this database reports schema version ${version}, and these stores have only been checked against ${KNOWN_DRIVER_VERSIONS.join(', ')}. They write the driver's own checkpoint rows, so an unfamiliar version is refused rather than guessed at.`,
    )
  }
}

/**
 * Read before the record table is created. A file written by a different version
 * of this package holds a table whose shape `CREATE TABLE IF NOT EXISTS` would
 * leave alone, and saying so here beats failing later on a missing column.
 */
function assertStoreVersion(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS projection_meta (
      id      INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL
    ) STRICT;
  `)
  const row = database.prepare('SELECT version FROM projection_meta WHERE id = 1').get()
  if (row === undefined) return
  const version = asInteger(row['version'])
  if (version !== STORE_SCHEMA_VERSION) {
    throw new Error(
      `this database's projection tables were written by version ${version}, and this build speaks ${STORE_SCHEMA_VERSION}. Delete it and let it rebuild.`,
    )
  }
}

/**
 * Runs `body` with the write lock held.
 *
 * `node:sqlite` is synchronous and JS is single-threaded, so nothing else can
 * start a transaction on this connection while one of these is open — including
 * the driver, whose calls all return before a store's ever begins. IMMEDIATE
 * takes the write lock up front rather than failing on upgrade partway through.
 */
export function transaction<T>(database: DatabaseSync, body: () => T): T {
  database.exec('BEGIN IMMEDIATE')
  try {
    const result = body()
    database.exec('COMMIT')
    return result
  } catch (error) {
    database.exec('ROLLBACK')
    throw error
  }
}

/**
 * Writes the driver's `checkpoints` row directly, so it lands in the same
 * transaction as the records it claims.
 *
 * The driver's own `saveCheckpoint` cannot be used for this: it opens a
 * transaction, and SQLite refuses one inside another.
 *
 * Plain assignment rather than a maximum, matching the driver. A rewind is how a
 * projection gets rebuilt and neither of us can tell one from a mistake — and
 * the projection above already stops a batch that starts below the checkpoint
 * from dragging it backwards.
 */
export function writeCheckpointRow(
  database: DatabaseSync,
  reader: string,
  stream: StreamId,
  seq: number,
): void {
  database
    .prepare(
      `INSERT INTO checkpoints (reader, stream_key, seq, updated)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (reader, stream_key) DO UPDATE SET
         seq = excluded.seq,
         updated = excluded.updated`,
    )
    .run(reader, streamKey(stream), seq, tick(database))
}

/**
 * The next value of the driver's monotonic counter. Call inside a transaction,
 * so the bump rolls back with whatever it was ordering.
 */
function tick(database: DatabaseSync): number {
  const row = database.prepare('UPDATE meta SET tick = tick + 1 RETURNING tick').get()
  return asInteger(row?.['tick'])
}

export function asInteger(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  throw new TypeError(`expected an integer column, got ${typeof value}`)
}

export function asText(value: unknown): string {
  if (typeof value === 'string') return value
  throw new TypeError(`expected a text column, got ${typeof value}`)
}
