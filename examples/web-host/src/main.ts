/**
 * Starts the example server from the environment.
 *
 * - `PORT`: where to listen, 3000 by default.
 * - `WHORL_SECRET_HASH_KEY`: 32 bytes of hex. Required.
 * - `WHORL_POSTGRES_URL`: Postgres instead of the SQLite file.
 * - `ANTHROPIC_API_KEY`: Claude instead of the scripted model.
 */

import { provider } from './agent.js'
import { placeholderIdentity } from './identity.js'
import { secretHashKey } from './secret-key.js'
import { startServer } from './server.js'
import { openStorage, SQLITE_PATH } from './storage.js'

const storage = await openStorage({
  postgresUrl: process.env['WHORL_POSTGRES_URL'],
  sqlitePath: SQLITE_PATH,
})
const server = await startServer({
  storage,
  provider: provider(),
  secretHashKey: secretHashKey(),
  identity: placeholderIdentity,
  port: Number(process.env['PORT'] ?? 3000),
})
console.log(`Serving ${server.url} with the log in ${storage.description}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(error)
        process.exit(1)
      },
    )
  })
}
