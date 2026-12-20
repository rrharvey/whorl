/**
 * Writes `.env` with a fresh secret hash key the first time the example runs.
 *
 * DEVELOPMENT ONLY. Whorl keeps keyed hashes of secret content in permanent
 * records, and only this key can check them later. A real deployment loads
 * the key from its secret store, keeps it apart from the database, and keeps
 * it for as long as the database. Losing it does not lose any conversation,
 * but no one can check those hashes again.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

const ENV_FILE = '.env'

if (!existsSync(ENV_FILE)) {
  writeFileSync(ENV_FILE, `WHORL_SECRET_HASH_KEY=${randomBytes(32).toString('hex')}\n`, {
    mode: 0o600,
  })
  console.log('Wrote .env with a new development secret hash key. Keep it with data/.')
}
