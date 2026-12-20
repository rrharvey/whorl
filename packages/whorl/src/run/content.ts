/**
 * Hashing and minting content the framework produces itself.
 *
 * A model's answer arrives as text and has to become a `ContentPart` before it
 * can go in an event, which means something has to compute `bytes` and `hash`.
 * That is here rather than in the adapter, so every provider's output is
 * measured and hashed the same way and two adapters cannot disagree about what
 * the same string weighs.
 */

import { createHash } from 'node:crypto'
import type { ContentHash, InlineContent } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'

const UTF8 = new TextEncoder()

/**
 * `sha256:<hex>` — an unkeyed hash, so it identifies content by its value and
 * lets anyone verify it wasn't changed, without needing a secret key.
 *
 * SHA-256 rather than something faster because these hashes go into permanent
 * events and are the only proof a payload was not altered. That needs an
 * algorithm nobody can forge a match against, and one whose output is the same
 * bytes on every machine years from now — which a library that can change
 * between versions is not. The cost is nothing next to the network call it sits
 * beside, and no hashing happens in any hot loop.
 *
 * @advanced
 */
export function sha256(bytes: Uint8Array): ContentHash {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/**
 * Byte length as UTF-8, which is what `ContentPart.bytes` means.
 *
 * @advanced
 */
export function utf8Bytes(text: string): number {
  return UTF8.encode(text).length
}

/** The hash of a string the framework holds, as UTF-8. */
export function textHash(text: string): ContentHash {
  return sha256(UTF8.encode(text))
}

/**
 * The hash of the exact provider payload, which is what `renderedHash` on
 * `context.assembled` promises.
 *
 * It covers the request body and nothing else. Not the URL, not the headers,
 * not the API key — a reconstructor has none of those and is not being asked
 * to prove them.
 *
 * @stable
 */
export function renderedHash(body: Uint8Array): ContentHash {
  return sha256(body)
}

/**
 * An inline text part, measured and hashed.
 *
 * @stable
 */
export function inlineText(
  text: string,
  tags: readonly ContentTag[] = [],
  mediaType = 'text/plain',
): InlineContent {
  const bytes = UTF8.encode(text)
  return { kind: 'inline', mediaType, bytes: bytes.length, hash: sha256(bytes), tags, data: text }
}
