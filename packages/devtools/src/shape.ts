/**
 * How a `ContentPart` shows up in a dev tools view.
 *
 * Content shows here, unlike diagnostics. Diagnostics sends records to another
 * company's machine, so it shows shape only. The dev tools show the operator's
 * own database on the operator's own screen. What is
 * never shown is what was never written: a `dropped` part stays a shape, and
 * inline text is what it is.
 */

import type { ContentPart } from '@rrharvey/whorl/events'

/**
 * A content part as the dev tools show it: inline text, a stored reference, or
 * a dropped secret.
 *
 * @advanced
 */
export type ContentSummary =
  | {
      readonly kind: 'inline'
      readonly mediaType: string
      readonly bytes: number
      readonly hash: string
      readonly tags: readonly string[]
      readonly text: string
    }
  | {
      readonly kind: 'ref'
      readonly mediaType: string
      readonly bytes: number
      readonly hash: string
      readonly tags: readonly string[]
      readonly uri: string
      readonly preview?: string
    }
  | {
      readonly kind: 'dropped'
      readonly mediaType: string
      readonly bytes: number
      readonly hash: string
      readonly tags: readonly string[]
    }

/**
 * Turns a content part into what the dev tools show.
 *
 * @internal
 */
export function summarizeContent(part: ContentPart): ContentSummary {
  if (part.kind === 'inline') {
    return {
      kind: 'inline',
      mediaType: part.mediaType,
      bytes: part.bytes,
      hash: part.hash,
      tags: part.tags,
      text: part.data,
    }
  }
  if (part.kind === 'ref') {
    return {
      kind: 'ref',
      mediaType: part.mediaType,
      bytes: part.bytes,
      hash: part.hash,
      tags: part.tags,
      uri: part.uri,
      ...(part.preview === undefined ? {} : { preview: part.preview }),
    }
  }
  return {
    kind: 'dropped',
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags: part.tags,
  }
}
