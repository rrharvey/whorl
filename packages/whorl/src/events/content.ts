/**
 * `ContentPart` — one type for every place content shows up: message bodies,
 * tool arguments, tool results.
 *
 * The metadata is the same on all three variants and never optional. So audit
 * can record proof, diagnostics can record shape, and the client projection can
 * decide whether to fetch the content, none of them touching the blob store.
 *
 * Inline is not a different kind of content. It is the same content, already in
 * hand. Where the size cutoff sits is host policy and can move in a point
 * release, so it stays out of the type.
 */

import type { ContentTag } from './tags.js'

/**
 * `<algorithm>:<digest>` — `sha256:9f86d081…`.
 *
 * The prefix names the algorithm, so it can change without ambiguity and the
 * two kinds stay apart on sight.
 *
 * Plain hashes address and verify content. Keyed hashes (`hmac-sha256:…`) are
 * what audit keeps after the content is deleted. A plain hash of short,
 * guessable content can be undone by hashing guesses until one matches. Without
 * a key, audit's proof would turn into that guessing tool the moment the
 * content went away.
 *
 * A keyed hash is not anonymity. Equal hashes still mean equal content to anyone
 * holding two records, and the key protects nothing once it leaks.
 *
 * @stable
 */
export type ContentHash = `${string}:${string}`

interface ContentPartBase {
  readonly mediaType: string
  /** Byte length of the content itself as UTF-8. Not of any wrapper it travels in. */
  readonly bytes: number
  readonly hash: ContentHash
  /** Empty means restricted — see `CONTENT_TAGS`. */
  readonly tags: readonly ContentTag[]
}

/**
 * Small text carried in the event. Binary is always a `ref`, whatever its size.
 *
 * @stable
 */
export interface InlineContent extends ContentPartBase {
  readonly kind: 'inline'
  readonly data: string
  /** The file name the content arrived with. Absent on content that was never a file. */
  readonly name?: string
}

/**
 * Content stored as a blob, named by its uri.
 *
 * @stable
 */
export interface RefContent extends ContentPartBase {
  readonly kind: 'ref'
  readonly uri: string
  /** The file name the content arrived with. Absent on content that was never a file. */
  readonly name?: string
  /**
   * First N characters, for debugging. Never build state from it. It is here so
   * a log file stays readable while you work.
   */
  readonly preview?: string
}

/**
 * Content thrown away before the event was written. Today the only kind is
 * `secret`.
 *
 * The event still records honestly that something credential-shaped was here:
 * the size and the keyed hash survive as proof. The value never enters the log
 * at all, so backups, retention windows, and deletion cascades have nothing to
 * leak.
 *
 * It gets its own variant instead of an empty `ref` so that no consumer tries
 * to fetch something that was never going to be there.
 *
 * @stable
 */
export interface DroppedContent extends ContentPartBase {
  readonly kind: 'dropped'
}

/**
 * One piece of content on an event: inline bytes, a reference to a stored blob,
 * or a dropped secret.
 *
 * @stable
 */
export type ContentPart = InlineContent | RefContent | DroppedContent
