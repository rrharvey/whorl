/**
 * The key that hashes a dropped secret, generated once and kept beside the
 * database it protects — not inside it, since that is the file the key
 * protects.
 *
 * `examples/chat` reads this from `WHORL_SECRET_HASH_KEY` and refuses to start
 * without it, which is the right call for a host that already has a secrets
 * story. A developer trying the framework for the first time does not, and a
 * silent "verify and replay report not configured" is a worse first five
 * minutes than a generated file with a warning on it.
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { SecretHashKey } from '@rrharvey/whorl-conversation'

const KEY_BYTES = 32

/** Named after the key material rather than a constant, so a rotated key cannot reuse an old id. */
function keyId(key: Uint8Array): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

/**
 * Reads the sidecar file next to `dbPath`, or generates and writes one.
 *
 * The path is `${dbPath}.secret-key`, resolved the same way `dbPath` itself
 * is — relative to the process's working directory when this runs. Written
 * with owner-only permissions, since it is the one file in this setup with
 * anything worth protecting in it.
 */
export function loadOrCreateSecretHashKey(dbPath: string): SecretHashKey {
  const path = `${dbPath}.secret-key`
  if (existsSync(path)) {
    const key = readFileSync(path)
    return { id: keyId(key), key }
  }

  const key = randomBytes(KEY_BYTES)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, key, { mode: 0o600 })
  // oxlint-disable-next-line eslint/no-console -- a one-time notice on first run, not routine output
  console.warn(
    `whorl-agent: generated a secret hash key at ${path}. Keep it — if it's lost, hashes of ` +
      `already-dropped secrets in this database can no longer be checked.`,
  )
  return { id: keyId(key), key }
}
