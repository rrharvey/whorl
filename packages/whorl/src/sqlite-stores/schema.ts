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
import { type StreamId } from '../log/index.js'
import { migrationsToRun, type SchemaMigration } from '../log/migration.js'
import { streamKey } from '../log/stream.js'

/**
 * Bumped whenever the tables below change shape, together with a new entry in
 * the store migrations that moves a file from the old shape to the new one.
 * Opening a store runs the migrations an older file needs.
 *
 * @stable
 */
export const STORE_SCHEMA_VERSION = 1

/**
 * The steps that bring older store tables up to {@link STORE_SCHEMA_VERSION},
 * one per version after the first. Empty while the tables still have their
 * first shape.
 */
const STORE_MIGRATIONS: readonly SchemaMigration<DatabaseSync>[] = []

/**
 * The driver schema versions these tables have been checked to sit beside.
 *
 * Bumping `SCHEMA_VERSION` in `@rrharvey/whorl/sqlite` should mean coming back
 * here, looking at `checkpoints` and `meta`, and adding the new number once
 * those two still line up with what {@link writeCheckpointRow} writes.
 *
 * Only the current number is needed: the driver migrates an older file when it
 * opens it, before any store is handed the database.
 */
const KNOWN_DRIVER_VERSIONS: readonly number[] = [1]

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
 *
 * `case_ref`, `variant` and `trial_index` are lifted out for the same reason,
 * one level up: an experiment's results are grouped by variant and by case, and
 * with those inside the JSON every such query would read every row in the table
 * to find the ones it wanted.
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
  case_ref       TEXT,
  variant        TEXT,
  trial_index    INTEGER,
  record         TEXT    NOT NULL,
  PRIMARY KEY (reader, source_event, scorer, scorer_version)
) STRICT;

CREATE INDEX IF NOT EXISTS eval_records_by_conversation
  ON eval_records (reader, tenant, conversation);

CREATE INDEX IF NOT EXISTS eval_records_by_id
  ON eval_records (reader, id);

CREATE INDEX IF NOT EXISTS eval_records_by_experiment
  ON eval_records (reader, experiment, variant, case_ref);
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

/**
 * One row per version of an experiment, never rewritten.
 *
 * The version is half the key rather than a column that moves, because editing
 * a declaration has to leave the one a finished run was scored under exactly
 * where it was. Everything about the declaration stays in its JSON; the columns
 * are the ones a lookup narrows on.
 */
const EXPERIMENT_SCHEMA = `
CREATE TABLE IF NOT EXISTS experiments (
  experiment TEXT    NOT NULL,
  version    INTEGER NOT NULL,
  tenant     TEXT    NOT NULL,
  dataset    TEXT    NOT NULL,
  declared   INTEGER NOT NULL,
  record     TEXT    NOT NULL,
  PRIMARY KEY (experiment, version)
) STRICT;

CREATE INDEX IF NOT EXISTS experiments_by_tenant
  ON experiments (tenant, experiment);
`

/**
 * One row per run of an experiment, keyed on the ref its eval runs carry.
 *
 * Rewritten rather than appended to: an execution starts as `running` and is
 * written again when it stops. That is the opposite rule from the declaration
 * beside it, which is why the two are different tables.
 *
 * The row carries which variants were abandoned, and that fact exists nowhere
 * else. A variant given up on is characterized by runs that never started, and
 * there is no event for a run that never started — so a score query cannot tell
 * an abandoned variant from one whose rows a filter happened to drop.
 */
const EXECUTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS experiment_executions (
  experiment_ref TEXT    NOT NULL PRIMARY KEY,
  experiment     TEXT    NOT NULL,
  version        INTEGER NOT NULL,
  tenant         TEXT    NOT NULL,
  state          TEXT    NOT NULL,
  started        INTEGER NOT NULL,
  ended          INTEGER,
  record         TEXT    NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS experiment_executions_by_experiment
  ON experiment_executions (experiment, started);
`

/**
 * The rows a host recorder writes, one per outside call a tool made. A row is
 * keyed on its conversation and its id, because the recorder writes each record
 * twice and the second write replaces the first, and because erasing a
 * conversation removes its rows by those two columns. `run` is lifted out of
 * the JSON because a reader asks for the rows of a set of runs.
 *
 * Adding this table left `STORE_SCHEMA_VERSION` where it was. A database
 * written before it existed gains it the first time the store opens, and no
 * other table changed shape.
 */
const HOST_RECORDS_SCHEMA = `
CREATE TABLE IF NOT EXISTS host_records (
  tenant       TEXT NOT NULL,
  conversation TEXT NOT NULL,
  id           TEXT NOT NULL,
  run          TEXT NOT NULL,
  record       TEXT NOT NULL,
  PRIMARY KEY (tenant, conversation, id)
) STRICT;

CREATE INDEX IF NOT EXISTS host_records_by_run
  ON host_records (tenant, conversation, run);
`

export type StoreTable =
  | 'audit_records'
  | 'metrics_records'
  | 'eval_records'
  | 'dataset_cases'
  | 'experiments'
  | 'experiment_executions'
  | 'host_records'

const SCHEMAS: Readonly<Record<StoreTable, string>> = {
  audit_records: AUDIT_SCHEMA,
  metrics_records: METRICS_SCHEMA,
  eval_records: EVAL_SCHEMA,
  dataset_cases: DATASET_SCHEMA,
  experiments: EXPERIMENT_SCHEMA,
  experiment_executions: EXECUTION_SCHEMA,
  host_records: HOST_RECORDS_SCHEMA,
}

/**
 * Makes sure the database can hold one of these tables, and creates it.
 *
 * Safe to call more than once, and it is — every store checks the same two
 * versions, and a host may open all of them against one file.
 */
export function prepareStoreSchema(database: DatabaseSync, table: StoreTable): void {
  assertDriverVersion(database)
  transaction(database, () => {
    migrateStoreTables(database, STORE_SCHEMA_VERSION, STORE_MIGRATIONS)
    database.exec(SCHEMAS[table])
  })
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
 * Brings the store tables to `current` and records it in `projection_meta`.
 *
 * Runs before a record table is created. A file written by an older version
 * holds tables whose shape `CREATE TABLE IF NOT EXISTS` would leave alone, so
 * the migrations reshape them first. Refuses tables a newer version wrote.
 * Call it inside a write transaction, so a failed step changes nothing.
 *
 * @internal
 */
export function migrateStoreTables(
  database: DatabaseSync,
  current: number,
  migrations: readonly SchemaMigration<DatabaseSync>[],
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS projection_meta (
      id      INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL
    ) STRICT;
  `)
  const row = database.prepare('SELECT version FROM projection_meta WHERE id = 1').get()
  if (row !== undefined) {
    const found = asInteger(row['version'])
    for (const step of migrationsToRun(
      migrations,
      found,
      current,
      "this database's store tables",
    )) {
      try {
        const result = step.up(database)
        if (result instanceof Promise) {
          throw new Error('a SQLite migration must finish synchronously, as node:sqlite does')
        }
      } catch (error) {
        throw new Error(
          `the store migration to version ${step.version} (${step.description}) failed`,
          { cause: error },
        )
      }
    }
  }
  database
    .prepare('INSERT OR REPLACE INTO projection_meta (id, version) VALUES (1, ?)')
    .run(current)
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
