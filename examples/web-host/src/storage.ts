/**
 * Where the log and the projections' rows live.
 *
 * Postgres when `WHORL_POSTGRES_URL` is set, so several server processes can
 * share one database. A SQLite file otherwise, which suits one process on one
 * machine. Both keep the metrics and audit rows beside the log, so each
 * projection saves its rows and its position in one transaction.
 */

import { fileURLToPath } from 'node:url'
import { PostgresDriver } from '@rharvey/whorl-postgres'
import { PostgresAuditStore, PostgresMetricsStore } from '@rharvey/whorl-postgres/stores'
import type { AuditStore } from '@rharvey/whorl/audit'
import type { StorageDriver } from '@rharvey/whorl/log'
import type { MetricsStore } from '@rharvey/whorl/metrics'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { SqliteAuditStore, SqliteMetricsStore } from '@rharvey/whorl/sqlite-stores'

/** The SQLite file. The dev tools open the same one, to show what the server does. */
export const SQLITE_PATH = fileURLToPath(new URL('../data/web-host.db', import.meta.url))

/** The driver and the two stores the server needs. */
export interface Storage {
  readonly driver: StorageDriver
  readonly metrics: MetricsStore
  readonly audit: AuditStore
  /** Where the log is, for the startup line. */
  readonly description: string
}

/** Opens Postgres at `postgresUrl` when given, or the SQLite file at `sqlitePath`. */
export async function openStorage(options: {
  readonly postgresUrl: string | undefined
  readonly sqlitePath: string
}): Promise<Storage> {
  if (options.postgresUrl !== undefined && options.postgresUrl !== '') {
    const driver = await PostgresDriver.connect({ connectionString: options.postgresUrl })
    return {
      driver,
      metrics: await PostgresMetricsStore.open(driver),
      audit: await PostgresAuditStore.open(driver),
      description: `Postgres, schema ${driver.schema}`,
    }
  }
  const driver = new SqliteDriver({ path: options.sqlitePath })
  return {
    driver,
    metrics: new SqliteMetricsStore(driver),
    audit: new SqliteAuditStore(driver),
    description: options.sqlitePath,
  }
}
