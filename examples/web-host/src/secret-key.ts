/**
 * The key that hashes dropped secrets. The server and the dev tools both write
 * to one log, so they load the same key.
 */

import type { SecretHashKey } from '@rharvey/whorl/conversation'

/**
 * Reads the key from `WHORL_SECRET_HASH_KEY`.
 *
 * REPLACE: read the key from your secret store. The id names the key in every
 * hash it makes, so give a rotated key a new id.
 */
export function secretHashKey(): SecretHashKey {
  const key = Buffer.from(process.env['WHORL_SECRET_HASH_KEY'] ?? '', 'hex')
  if (key.length < 32) {
    throw new Error('set WHORL_SECRET_HASH_KEY to 32 bytes of hex, such as `openssl rand -hex 32`')
  }
  return { id: 'k1', key }
}
