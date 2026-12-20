/**
 * What a family of durable stores hands the kit.
 *
 * A family is one store of each kind, all keeping their rows in the same
 * database as the log: audit, metrics, eval, dataset, experiment, and
 * execution. `whorl/sqlite-stores` is one family and `whorl-postgres/stores` is
 * another. The kit runs the same cases against each, so the two cannot drift
 * apart.
 *
 * The read methods below return promises in both families, so a host can move
 * from one database to the other without rewriting its reads. The shapes are the ones the suite calls and nothing more, so a family
 * is free to offer more on top.
 */

import type { AuditRecord, AuditStore } from '@rrharvey/whorl/audit'
import type {
  DatasetStore,
  DistributionQuery,
  EvalStore,
  ExecutionStore,
  ExperimentExecution,
  ExperimentStore,
  ScoreQuery,
  ScoreRecord,
  ScoreSummary,
  VariantDistribution,
} from '@rrharvey/whorl/eval'
import type { ConversationId, RunId, TenantId } from '@rrharvey/whorl/events'
import type { StorageDriver } from '@rrharvey/whorl/log'
import type {
  MetricsRecord,
  MetricsStore,
  MetricsTotals,
  TotalsQuery,
} from '@rrharvey/whorl/metrics'

/**
 * The narrowing every record store's `records` takes.
 *
 * @stable
 */
export interface RecordQuery {
  readonly reader?: string
  readonly tenantId?: TenantId
  readonly conversationId?: ConversationId
  readonly runId?: RunId
  /** No default. Left off, a query reads every row. */
  readonly limit?: number
}

/**
 * An audit store whose reads return promises, as every durable driver's do.
 *
 * @stable
 */
export interface DurableAuditStore extends AuditStore {
  get(reader: string, id: string): Promise<AuditRecord | undefined>
  records(query?: RecordQuery): Promise<readonly AuditRecord[]>
  /** How many records the query selects. Ignores `limit`. */
  count(query?: RecordQuery): Promise<number>
}

/**
 * A metrics store whose reads return promises, as every durable driver's do.
 *
 * @stable
 */
export interface DurableMetricsStore extends MetricsStore {
  get(reader: string, id: string): Promise<MetricsRecord | undefined>
  records(query?: RecordQuery): Promise<readonly MetricsRecord[]>
  /** How many rows the store holds. */
  count(): Promise<number>
  totals(query?: TotalsQuery): Promise<MetricsTotals>
}

/**
 * A query for eval score records, narrowed the way the store kit checks it.
 *
 * @stable
 */
export interface ScoreRecordQuery extends RecordQuery {
  readonly scorerId?: string
  readonly experimentRef?: string
  readonly variantId?: string
  readonly caseRef?: string
}

/**
 * An eval store whose reads return promises, as every durable driver's do.
 *
 * @stable
 */
export interface DurableEvalStore extends EvalStore {
  records(query?: ScoreRecordQuery): Promise<readonly ScoreRecord[]>
  /** How many rows the store holds. */
  count(): Promise<number>
  summarize(query?: ScoreQuery): Promise<readonly ScoreSummary[]>
  distributions(
    execution: ExperimentExecution,
    query?: DistributionQuery,
  ): Promise<readonly VariantDistribution[]>
}

/**
 * One family, as the kit drives it.
 *
 * `TDriver` is the family's own driver type, so each method can reach what it
 * needs, such as a SQLite connection or a Postgres pool, without a cast.
 *
 * @stable
 */
export interface StoreFamily<TDriver extends StorageDriver> {
  /**
   * Starts a case on storage nothing else has touched, and returns a function
   * that opens a driver over it.
   *
   * The kit calls that function more than once in some cases, closing the
   * earlier driver first. That is how it stands in for a restart, so every
   * call must open the same storage.
   */
  fresh(): Promise<() => Promise<TDriver>>

  audit(driver: TDriver): Promise<DurableAuditStore>
  metrics(driver: TDriver): Promise<DurableMetricsStore>
  eval(driver: TDriver): Promise<DurableEvalStore>
  dataset(driver: TDriver): Promise<DatasetStore>
  experiment(driver: TDriver): Promise<ExperimentStore>
  execution(driver: TDriver): Promise<ExecutionStore>

  /**
   * Runs one read-only SQL statement against the stores' tables, named
   * without any schema prefix, and returns its rows.
   *
   * The kit uses it for what the JSON in a row cannot show: that a failed
   * score left its value column empty, and that a tombstone removed a case's
   * bytes. The SQL it sends is plain enough to mean the same thing on SQLite
   * and Postgres. Numbers may come back as strings, so the kit converts them.
   */
  query(driver: TDriver, sql: string): Promise<readonly Record<string, unknown>[]>

  /**
   * Stamps the stores' own tables with another version number, so the next
   * store opened over them should refuse.
   */
  setStoreVersion(driver: TDriver, version: number): Promise<void>

  /**
   * Stamps the driver's schema with another version number, so the next store
   * opened over it should refuse.
   *
   * Optional, because only a family that writes the driver's own rows itself
   * needs the check. A family that saves checkpoints through a function the
   * driver package exports has no copy of the driver's schema to fall out of
   * step with, and leaves this out. The case then skips.
   */
  setDriverVersion?(driver: TDriver, version: number): Promise<void>
}
