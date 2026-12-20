/**
 * Which database the dev tools read.
 *
 * One resolver, used by the CLI and the server both, so `--db` and `WHORL_DB`
 * mean the same thing everywhere they are honored. The CLI is a library caller
 * that happens to run in a shell, not a second place this decision gets made.
 */

import { SqliteDriver } from '@rrharvey/whorl/sqlite'
import { DEFAULT_DATABASE_PATH } from '@rrharvey/whorl/sqlite/advanced'

/**
 * Which SQLite database the dev tools open.
 *
 * @stable
 */
export interface DatabaseOptions {
  /** Wins over the environment. */
  readonly path?: string
}

/**
 * `--db` (as `path`), then `WHORL_DB`, then the reference driver's own default.
 *
 * @internal
 */
export function resolveDatabasePath(options: DatabaseOptions = {}): string {
  return options.path ?? process.env['WHORL_DB'] ?? DEFAULT_DATABASE_PATH
}

/**
 * Opens the reference driver on the resolved path. The caller closes it.
 *
 * @stable
 */
export function openDriver(options: DatabaseOptions = {}): SqliteDriver {
  return new SqliteDriver({ path: resolveDatabasePath(options) })
}
