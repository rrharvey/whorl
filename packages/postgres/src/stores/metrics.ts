/**
 * A metrics store that keeps its rows in the Postgres database the log lives
 * in.
 *
 * The rows survive a restart, so `totals` is a query over everything the meter
 * has ever folded. Rows and checkpoint go in one transaction, and the store says
 * so through `savesCheckpoint`. A row carries the id of the event that closed
 * its span and the store keys on it, so a re-fold overwrites and never counts
 * twice.
 *
 * Destroying a conversation does not remove these rows. What is left afterwards
 * is a per-conversation spend record under a stand-in id, with no conversation
 * to go with it. Whorl never deletes metrics rows. A host that wants them gone
 * after some time sweeps this table itself.
 */

import type { PostgresDriver } from '../index.js'
import {
  type MetricsBatch,
  type MetricsRecord,
  type MetricsStore,
  type MetricsTotals,
  type TotalsQuery,
} from '@rrharvey/whorl/metrics'
import { totalUp } from '@rrharvey/whorl/metrics/advanced'
import {
  appendRecords,
  countRecords,
  getRecord,
  selectRecords,
  type RecordQuery,
} from './records.js'
import { prepareStoreSchema } from './schema.js'

/**
 * Which metrics rows to read from the Postgres metrics store.
 *
 * @stable
 */
export type MetricsQuery = RecordQuery

/**
 * The metrics store on Postgres. It writes metrics rows and the reader's
 * position in one transaction.
 *
 * @stable
 */
export class PostgresMetricsStore implements MetricsStore {
  /**
   * Set, because {@link PostgresMetricsStore.append} writes the checkpoint row
   * itself. The projection above then writes none.
   */
  readonly savesCheckpoint = true

  readonly #driver: PostgresDriver

  /** Creates the table if it is missing, and refuses one written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresMetricsStore> {
    await prepareStoreSchema(driver, 'metrics_records')
    return new PostgresMetricsStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
  }

  append(batch: MetricsBatch): Promise<void> {
    return appendRecords(this.#driver, 'metrics_records', batch, (record) => record.kind)
  }

  get(reader: string, id: string): Promise<MetricsRecord | undefined> {
    return getRecord(this.#driver, 'metrics_records', reader, id)
  }

  /**
   * Every row the query selects, ordered by reader, then conversation, then
   * run, then position. The run and the position come off the record, which
   * can differ from the stream it was folded from: an expired tool call is
   * recorded from the conversation's stream but names the run whose call it
   * was.
   */
  async records(query: MetricsQuery = {}): Promise<readonly MetricsRecord[]> {
    return selectRecords(this.#driver, 'metrics_records', query)
  }

  /** How many rows the query selects, reading none of them. `limit` is ignored. */
  count(query: MetricsQuery = {}): Promise<number> {
    return countRecords(this.#driver, 'metrics_records', query)
  }

  /**
   * What the query selects, added up.
   *
   * SQL narrows on reader and conversation and nothing else, and then the
   * shared aggregator applies the whole query again over what came back. The
   * reason is `runId`: a run's bill includes the runs beneath it, found by
   * walking `parentRunId` from row to row, so a filter applied before that walk
   * can cut the chain. Reader and conversation are safe to push down because no
   * chain crosses either one.
   *
   * So a query naming a run but no conversation reads every row for the
   * reader. That cost grows with the table, and it is the first thing to fix
   * when a deployment's meter gets large.
   */
  async totals(query: TotalsQuery = {}): Promise<MetricsTotals> {
    const scoped = await this.records({
      ...(query.reader === undefined ? {} : { reader: query.reader }),
      ...(query.conversationId === undefined ? {} : { conversationId: query.conversationId }),
    })
    return totalUp(scoped, query)
  }
}
