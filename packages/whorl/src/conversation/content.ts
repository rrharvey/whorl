/**
 * The keyed hash a dropped secret keeps.
 *
 * When content is thrown away for being a credential, the event still records
 * its size and its hash as proof that something was there. A plain hash is no
 * proof once the value is gone: credentials are short and predictable, so
 * anyone holding the log could hash guesses until one matched and recover the
 * secret the drop was meant to protect. Mixing in a key the log does not
 * contain takes that away.
 */

import { createHmac } from 'node:crypto'
import type { ContentHash } from '../events/index.js'

/**
 * A key shorter than the hash it feeds is the weak part of the chain, and
 * `createHmac` pads a short key with zeros without complaining.
 */
const MIN_KEY_BYTES = 32

/**
 * The key Whorl uses to hash a dropped secret, so the hash can be checked later
 * without keeping the secret.
 *
 * @stable
 */
export interface SecretHashKey {
  /**
   * Names which key produced a hash, so tombstones written before a rotation
   * stay checkable afterwards. Goes into permanent events and cannot be added
   * back later, so it is not optional.
   */
  readonly id: string
  /** At least 32 random bytes. */
  readonly key: Uint8Array
}

/**
 * Turns the plain hash of content into the keyed hash its tombstone keeps.
 *
 * @stable
 */
export type SecretHasher = (hash: ContentHash) => ContentHash

/**
 * Builds the hasher, checking the key once here rather than on every drop.
 *
 * Dropping a secret is a rare path, so a key problem found at drop time would
 * surface months late and lose a message with it. Every run pays for this call
 * at startup instead.
 *
 * The result is `hmac-sha256:<key id>:<64 hex>`, over the complete plain hash
 * string including its own `sha256:` prefix. Hashing the whole string rather
 * than the digest alone leaves nothing for a later verifier to guess about.
 *
 * @internal
 */
export function secretHasher(config: SecretHashKey): SecretHasher {
  if (config.id.length === 0 || config.id.includes(':')) {
    throw new TypeError(
      `secret hash key id must be non-empty and hold no ":", got ${JSON.stringify(config.id)}`,
    )
  }
  if (config.key.length < MIN_KEY_BYTES) {
    throw new TypeError(
      `secret hash key must be at least ${MIN_KEY_BYTES} bytes, got ${config.key.length}`,
    )
  }
  // Copied because a caller that wipes its own buffer after handing it over is
  // doing the right thing, and should not silently change what this produces.
  // Constructed rather than sliced: on a `Buffer`, `slice` hands back a view of
  // the same memory and would copy nothing.
  const key = new Uint8Array(config.key)
  return (hash) =>
    `hmac-sha256:${config.id}:${createHmac('sha256', key).update(hash, 'utf8').digest('hex')}`
}
