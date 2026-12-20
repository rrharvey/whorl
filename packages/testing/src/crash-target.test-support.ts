/**
 * The driver the crash suite's child process opens.
 *
 * Node runs this file directly in the child, with no test runner to compile
 * the package's sources. So it imports the built package, which `pnpm check`
 * produces before it runs tests.
 */

import { SqliteDriver } from '@rrharvey/whorl/sqlite'

export default function open(path: string): SqliteDriver {
  return new SqliteDriver({ path })
}
