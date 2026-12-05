/**
 * Content redaction — the one thing every other file in this package leans on.
 *
 * `ContentPart` already carries tags that say what a piece of content *is*
 * (`docs/content-parts.md`, `packages/events/src/tags.ts`). This is where the
 * client-stream sink turns that into a decision about what it may show: a tag
 * in `revealTags` means the bytes pass through, anything else — no tags,
 * an internal tag, a tag this build has never heard of — comes out redacted.
 *
 * That last case matters on purpose. Every other reader in this codebase
 * treats an unrecognized tag as safe to keep, because it never learned to
 * withhold it (`packages/events/README.md`'s must-ignore contract). A
 * redaction boundary has to read backwards: a tag this build does not
 * recognize must be treated as *not* in `revealTags`, because passing it
 * through is exactly how something sensitive would leak the moment the tag
 * vocabulary grows. `revealTags` being a `ReadonlySet<ContentTag>` gets this
 * for free — an unrecognized string was never going to be `in` it.
 */

import type { ContentHash, ContentPart, ContentTag } from '@rrharvey/whorl-events'

interface ClientContentBase {
  readonly mediaType: string
  readonly bytes: number
  readonly hash: ContentHash
  readonly tags: readonly ContentTag[]
}

/** Inline text, revealed. */
export interface VisibleInlineContent extends ClientContentBase {
  readonly kind: 'inline'
  readonly data: string
}

/** A reference, revealed. The client still has to resolve it itself. */
export interface VisibleRefContent extends ClientContentBase {
  readonly kind: 'ref'
  readonly uri: string
  readonly preview?: string
}

/**
 * Metadata only. Covers a policy-redacted part and a `secret`-tagged part
 * dropped at emit alike — the client never gets to tell the two apart, because
 * from where it sits there is nothing else to tell: no data, no reference,
 * proof it was there.
 */
export interface RedactedContent extends ClientContentBase {
  readonly kind: 'redacted'
}

export type ClientContent = VisibleInlineContent | VisibleRefContent | RedactedContent

/**
 * What a client sees with no host override: the user's own words and the
 * model's own output. Everything else — reasoning, system prompts, tool
 * arguments and results, dropped secrets — is redacted by default. The client
 * is the least trusted reader of the log, so anything not known to be safe
 * for it stays hidden unless the host says otherwise.
 */
export const DEFAULT_REVEAL_TAGS: ReadonlySet<ContentTag> = new Set([
  'user-content',
  'model-output',
])

/**
 * Redacts one piece of content for the client sink.
 *
 * A `dropped` part (a secret, thrown away before the event was even written)
 * is always redacted, whatever `revealTags` says — there is no data behind it
 * to reveal. Otherwise the part is visible when at least one of its tags is in
 * `revealTags`. Empty `tags` and unrecognized tags both fail that check, which
 * is what makes "untagged means restricted" (the taxonomy's rule for storage)
 * hold here too, with no separate case for it.
 */
export function projectContent(
  part: ContentPart,
  revealTags: ReadonlySet<ContentTag> = DEFAULT_REVEAL_TAGS,
): ClientContent {
  const base: ClientContentBase = {
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags: part.tags,
  }

  if (part.kind === 'dropped') return { ...base, kind: 'redacted' }

  const visible = part.tags.some((tag) => revealTags.has(tag))
  if (!visible) return { ...base, kind: 'redacted' }

  if (part.kind === 'inline') return { ...base, kind: 'inline', data: part.data }
  return {
    ...base,
    kind: 'ref',
    uri: part.uri,
    ...(part.preview === undefined ? {} : { preview: part.preview }),
  }
}
