/**
 * Durable audit, metrics, eval, dataset and host record stores on the
 * reference SQLite file.
 *
 * `@rrharvey/whorl-audit`, `@rrharvey/whorl-metrics`, and `@rrharvey/whorl-eval`
 * each ship a store that keeps everything in a Map, which is durable for exactly
 * as long as the process is. These keep the same records in the database the log
 * already lives in, so one file holds a local host's whole state — the log, the
 * checkpoints, the audit trail, the meter, and the scores.
 *
 * Its own package because of what a store like this has to know. Writing records
 * and the checkpoint in one transaction means writing the driver's `checkpoints`
 * row directly, so the code needs both the record shapes from the projection
 * packages and the table shapes from the driver. `@rrharvey/whorl-audit` must not
 * know about a driver, and `@rrharvey/whorl-sqlite` must not depend on the
 * projections above it, so the one place that can hold both is a package that
 * sits over all three.
 *
 * The dataset, experiment and execution stores are the odd ones out and
 * deliberately so. None is a projection and none keeps a checkpoint. The dataset
 * store holds a suite's own copies of content, taken at capture under a basis the
 * host asserted, and erases them by its own decision rather than by folding a
 * log. The experiment store holds configuration a person wrote before anything
 * ran, and the execution store holds what happened when it did — including which
 * variants were given up on, which is a fact no log carries. None of them is
 * ever registered with the deletion gate.
 *
 * The host record store is not a projection either. A host recorder writes it
 * from inside a tool handler, and the host erases a conversation's rows itself.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 *
 * @packageDocumentation
 */

export { SqliteAuditStore, type AuditQuery } from './audit.js'

export { SqliteDatasetStore } from './dataset.js'

export { SqliteEvalStore, type EvalQuery } from './eval.js'

export { SqliteExecutionStore } from './execution.js'

export { SqliteExperimentStore } from './experiment.js'

export { SqliteHostRecordStore } from './host-records.js'

export { SqliteMetricsStore, type MetricsQuery } from './metrics.js'

export { STORE_SCHEMA_VERSION } from './schema.js'
