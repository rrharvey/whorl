/**
 * The kit that qualifies a family of durable stores.
 *
 * A family is one store of each kind (audit, metrics, eval, dataset,
 * experiment, execution) keeping its rows in the same database as the log.
 * `runStoreConformance` takes a family and registers every case against it.
 * `whorl/sqlite-stores` and `whorl-postgres/stores` both run it, so the two
 * families share one body of tests and cannot drift apart.
 *
 * `runHostRecordStoreConformance` takes one host record store and registers
 * its cases. The memory, SQLite and Postgres stores all run it.
 *
 * It is its own package for the same reason the driver kit is: it knows the
 * projections and the record shapes, and nothing about any one database.
 *
 * @packageDocumentation
 */

export type {
  DurableAuditStore,
  DurableEvalStore,
  DurableMetricsStore,
  RecordQuery,
  ScoreRecordQuery,
  StoreFamily,
} from './family.js'
export { runStoreConformance } from './suite.js'
export { runHostRecordStoreConformance, type HostRecordStoreFamily } from './host-records.js'
