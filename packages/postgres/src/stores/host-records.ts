/**
 * A host record store in the Postgres database the log lives in.
 *
 * A host recorder writes here: one row for each outside call a tool made, such
 * as a model call or a paid search. The rows sit beside the log and never in
 * it. Nothing reads them back into a run.
 *
 * Destroying a conversation does not remove these rows. Labels, facts and kept
 * payloads can hold content, so a host that destroys a conversation calls the
 * recorder's `erase` for it too.
 */

import type { RunId } from '@rrharvey/whorl/events'
import type { ConversationScope } from '@rrharvey/whorl/log'
import type { HostRecord, HostRecordStore } from '@rrharvey/whorl/metrics'
import type { PostgresDriver } from '../index.js'
import { parse } from './records.js'
import { prepareStoreSchema, quotedSchema } from './schema.js'

/**
 * A host record store that keeps the records a host writes beside its runs in Postgres.
 *
 * @stable
 */
export class PostgresHostRecordStore implements HostRecordStore {
  readonly #driver: PostgresDriver
  readonly #s: string

  /** Creates the table if it is missing, and refuses one written by another version. */
  static async open(driver: PostgresDriver): Promise<PostgresHostRecordStore> {
    await prepareStoreSchema(driver, 'host_records')
    return new PostgresHostRecordStore(driver)
  }

  private constructor(driver: PostgresDriver) {
    this.#driver = driver
    this.#s = quotedSchema(driver)
  }

  async put(scope: ConversationScope, record: HostRecord): Promise<void> {
    await this.#driver.pool.query(
      `INSERT INTO ${this.#s}.host_records (tenant, conversation, id, run, record)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant, conversation, id) DO UPDATE SET
         run = excluded.run,
         record = excluded.record`,
      [scope.tenantId, scope.conversationId, record.id, record.runId, JSON.stringify(record)],
    )
  }

  async read(scope: ConversationScope, runIds: readonly RunId[]): Promise<readonly HostRecord[]> {
    if (runIds.length === 0) return []
    const result = await this.#driver.pool.query<{ record: string }>(
      `SELECT record FROM ${this.#s}.host_records
       WHERE tenant = $1 AND conversation = $2 AND run = ANY($3::text[])`,
      [scope.tenantId, scope.conversationId, runIds],
    )
    return result.rows.map((row) => parse<HostRecord>(row.record))
  }

  async erase(scope: ConversationScope): Promise<number> {
    const result = await this.#driver.pool.query(
      `DELETE FROM ${this.#s}.host_records WHERE tenant = $1 AND conversation = $2`,
      [scope.tenantId, scope.conversationId],
    )
    return result.rowCount ?? 0
  }
}
