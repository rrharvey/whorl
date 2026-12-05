/**
 * A storage driver on Postgres, for a host that already runs one.
 *
 * It keeps the SQLite driver's schema and rules, and it is qualified by
 * `@rrharvey/whorl-conformance`, the same kit every driver passes. It adds what
 * one SQLite file cannot give: many processes on many machines writing the same
 * log, and `watch`, which tells a reader in one process about an append made in
 * another.
 *
 * @packageDocumentation
 */

export { PostgresDriver, saveCheckpointWith, type PostgresDriverOptions } from './driver.js'
export { DEFAULT_SCHEMA, SCHEMA_VERSION } from './schema.js'
