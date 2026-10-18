/**
 * The driver the crash suite's child process opens.
 *
 * Node runs this file directly in the child, with no test runner to compile
 * the package's sources. So it imports the built `dist`, which `pnpm check`
 * produces before it runs tests.
 */

import { SqliteDriver } from '../dist/index.js'

export default function open(path: string): SqliteDriver {
  return new SqliteDriver({ path })
}
