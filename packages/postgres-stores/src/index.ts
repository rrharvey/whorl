/**
 * Durable audit, metrics, eval, dataset, experiment, execution and host record
 * stores, in the Postgres database the log already lives in.
 *
 * The Postgres counterpart to `@rrharvey/whorl-sqlite-stores`. Each store keeps
 * its rows in the Postgres driver's own schema, so a Postgres deployment has
 * one store to run and back up: the log, the checkpoints, the audit trail, the
 * meter, the scores, and the eval suites. The record stores write their rows
 * and the reader's checkpoint in one transaction, and say so through
 * `savesCheckpoint`.
 *
 * Every read returns a promise, unlike the SQLite family, whose `node:sqlite`
 * answers synchronously. Each store is made with an async `open(driver)`,
 * because creating its table talks to the server.
 *
 * Both families pass `@rrharvey/whorl-store-conformance`, one body of cases, so
 * the two cannot drift apart.
 *
 * The dataset, experiment, execution and host record stores are not
 * projections and keep no checkpoint. None of them is ever registered with the
 * deletion gate.
 *
 * @packageDocumentation
 */

export { PostgresAuditStore, type AuditQuery } from './audit.js'

export { PostgresDatasetStore } from './dataset.js'

export { PostgresEvalStore, type EvalQuery } from './eval.js'

export { PostgresExecutionStore } from './execution.js'

export { PostgresExperimentStore } from './experiment.js'

export { PostgresHostRecordStore } from './host-records.js'

export { PostgresMetricsStore, type MetricsQuery } from './metrics.js'

export { STORE_SCHEMA_VERSION } from './schema.js'
