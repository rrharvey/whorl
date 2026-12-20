/**
 * The key file `whorl-dev` keeps beside the database it opens.
 *
 * Whorl hashes a dropped secret with this key, so a tombstone can later prove
 * what the secret was without keeping it. A host with a secrets store passes
 * its own key. A developer trying Whorl for the first time has no such store,
 * so `whorl-dev` generates a key on the first run and writes it to a file.
 *
 * The file sits beside the database, as `<database>.secret-key`, and never
 * inside it, because the database is what the key protects. `whorl-dev` finds
 * it from the database path it has already resolved, so `--db`, the config's
 * `db` and the folder `whorl-dev` starts in all lead to the same file.
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { SecretHashKey } from '@rrharvey/whorl/conversation'

const KEY_BYTES = 32
const SUFFIX = '.secret-key'
const IN_MEMORY = ':memory:'

/** Named after the key material, so a new key can never reuse an old key's id. */
function keyId(key: Uint8Array): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

function generate(): SecretHashKey {
  const key = randomBytes(KEY_BYTES)
  return { id: keyId(key), key }
}

/** Where the key file for a database goes: `<database>.secret-key`, as an absolute path. */
export function secretKeyPath(dbPath: string): string {
  return `${resolve(dbPath)}${SUFFIX}`
}

/** What `loadOrCreateSecretKeyFile` needs to know besides the database path. */
export interface SecretKeyFileOptions {
  /**
   * Whether the database file was there before `whorl-dev` opened it. A new
   * key for a database that already holds a log cannot check the hashes
   * written under the old one, so that case gets a louder warning.
   */
  readonly databaseExisted: boolean
  /**
   * Another place a key for this database may sit: the config's `db` taken
   * from the folder `whorl-dev` started in, not from the config's folder.
   * When a key is there and none is beside the database, `whorl-dev` stops
   * and says to move it, so it does not write a second key for the same log.
   */
  readonly strayKeyDbPath?: string
  /** Where notices go. Defaults to `console.warn`. */
  readonly warn?: (message: string) => void
}

/**
 * Reads the key file beside `dbPath`, or generates one and writes it there
 * with owner-only permissions. An in-memory database gets a key that lives as
 * long as the process, with no file.
 *
 * Throws when a key file sits at the stray path and none sits beside the
 * database, naming both paths.
 */
export function loadOrCreateSecretKeyFile(
  dbPath: string,
  options: SecretKeyFileOptions,
): SecretHashKey {
  if (dbPath === IN_MEMORY) return generate()

  const path = secretKeyPath(dbPath)
  if (existsSync(path)) {
    const key = readFileSync(path)
    return { id: keyId(key), key }
  }

  // A key at the stray path belongs to this log only when no database sits
  // beside it. When one does, that key is the other database's own.
  const stray = options.strayKeyDbPath === undefined ? undefined : resolve(options.strayKeyDbPath)
  if (
    stray !== undefined &&
    stray !== resolve(dbPath) &&
    existsSync(`${stray}${SUFFIX}`) &&
    !existsSync(stray)
  ) {
    throw new Error(
      `found a secret hash key at ${stray}${SUFFIX}, where no database is, and none beside ` +
        `the database whorl-dev opens, ${resolve(dbPath)}. whorl-dev keeps the key beside its ` +
        `database. Move the file to ${path} and start whorl-dev again.`,
    )
  }

  const generated = generate()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, generated.key, { mode: 0o600 })
  const warn =
    options.warn ??
    ((message: string) => {
      // oxlint-disable-next-line eslint/no-console -- a notice the developer has to see, not routine output
      console.warn(message)
    })
  warn(
    options.databaseExisted
      ? `whorl-dev: no secret hash key beside ${resolve(dbPath)}, so it generated a new one at ` +
          `${path}. Hashes of secrets dropped under an earlier key can no longer be checked. If you ` +
          `still have the earlier key file, stop whorl-dev before sending a message and copy that ` +
          `file over the new one.`
      : `whorl-dev: generated a development secret hash key at ${path}, for this database only. ` +
          `Keep the file with the database and never delete it. Without it, nobody can check the ` +
          `hashes of secrets dropped from this log. A host serving real users keeps its key in a ` +
          `secret store instead.`,
  )
  return generated
}
