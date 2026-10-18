/**
 * The driver the crash suite's child process opens.
 *
 * Node runs this file directly in the child, with no test runner to compile
 * the package's sources. So it imports the built `dist`, which `pnpm check`
 * produces before it runs tests. The child inherits the parent's environment,
 * which is where the server URL comes from. The location is the schema.
 */

import { PostgresDriver } from '../dist/index.js'

export default function open(schema: string): Promise<PostgresDriver> {
  const url = process.env['WHORL_POSTGRES_URL']
  if (url === undefined) throw new Error('WHORL_POSTGRES_URL is not set')
  return PostgresDriver.connect({ connectionString: url, schema })
}
