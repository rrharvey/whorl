/**
 * Starts the example server from the environment.
 *
 * - `PORT`: where to listen, 3000 by default.
 * - `WHORL_SECRET_HASH_KEY`: 32 bytes of hex. Required.
 * - `WHORL_POSTGRES_URL`: Postgres instead of the SQLite file.
 * - `ANTHROPIC_API_KEY`: Claude instead of the scripted model.
 */

import { fileURLToPath } from 'node:url'
import type { SecretHashKey } from '@rrharvey/whorl/conversation'
import { provider } from './agent.js'
import { placeholderIdentity } from './identity.js'
import { startServer } from './server.js'
import { openStorage } from './storage.js'

/**
 * REPLACE: read the key from your secret store. The id names the key in every
 * hash it makes, so give a rotated key a new id.
 */
function secretHashKey(): SecretHashKey {
  const key = Buffer.from(process.env['WHORL_SECRET_HASH_KEY'] ?? '', 'hex')
  if (key.length < 32) {
    throw new Error('set WHORL_SECRET_HASH_KEY to 32 bytes of hex, such as `openssl rand -hex 32`')
  }
  return { id: 'k1', key }
}

const storage = await openStorage({
  postgresUrl: process.env['WHORL_POSTGRES_URL'],
  sqlitePath: fileURLToPath(new URL('../data/web-host.db', import.meta.url)),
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
