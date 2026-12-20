/**
 * A host record store that keeps its rows in the driver's own database.
 *
 * A host recorder writes here: one row for each outside call a tool made, such
 * as a model call or a paid search. The rows sit beside the log and never in
 * it. Nothing reads them back into a run, and they survive a restart, so
 * `whorl-dev` still shows them after it stops and starts again.
 *
 * Destroying a conversation does not remove these rows. Labels, facts and kept
 * payloads can hold content, so a host that destroys a conversation calls the
 * recorder's `erase` for it too.
 *
 * Scope, the same as the driver underneath it: single-user development and test.
 */

import type { DatabaseSync } from 'node:sqlite'
import type { RunId } from '../events/index.js'
import type { ConversationScope } from '../log/index.js'
import type { HostRecord, HostRecordStore } from '../metrics/index.js'
import type { SqliteDriver } from '../sqlite/index.js'
import { asText, prepareStoreSchema } from './schema.js'

/**
 * A host record store that keeps the records a host writes beside its runs in SQLite.
 *
 * @stable
 */
export class SqliteHostRecordStore implements HostRecordStore {
  readonly #database: DatabaseSync

  /**
   * Takes the driver, so this shares the one connection the driver holds. A
   * second connection on the same file would wait behind the driver's write
   * lock with no timeout to wait it out.
   */
  constructor(driver: SqliteDriver) {
    this.#database = driver.database
    prepareStoreSchema(this.#database, 'host_records')
  }

  // `async` although `node:sqlite` is not, so a failure rejects the promise
  // and never throws past a caller's `catch`.
  async put(scope: ConversationScope, record: HostRecord): Promise<void> {
    this.#database
      .prepare(
        `INSERT INTO host_records (tenant, conversation, id, run, record)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (tenant, conversation, id) DO UPDATE SET
           run = excluded.run,
           record = excluded.record`,
      )
      .run(scope.tenantId, scope.conversationId, record.id, record.runId, JSON.stringify(record))
  }

  async read(scope: ConversationScope, runIds: readonly RunId[]): Promise<readonly HostRecord[]> {
    if (runIds.length === 0) return []
    const rows = this.#database
      .prepare(
        `SELECT record FROM host_records
         WHERE tenant = ? AND conversation = ?
           AND run IN (SELECT value FROM json_each(?))`,
      )
      .all(scope.tenantId, scope.conversationId, JSON.stringify(runIds))
    return rows.map((row) => parse(row['record']))
  }

  async erase(scope: ConversationScope): Promise<number> {
    const result = this.#database
      .prepare('DELETE FROM host_records WHERE tenant = ? AND conversation = ?')
      .run(scope.tenantId, scope.conversationId)
    return Number(result.changes)
  }
}

/** This build wrote the row, so the shape is trusted. */
function parse(value: unknown): HostRecord {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(asText(value)) as HostRecord
}
