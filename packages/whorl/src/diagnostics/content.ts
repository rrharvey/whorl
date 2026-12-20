/**
 * Content shape — what diagnostics keeps of a payload, which is never the bytes.
 *
 * The client sink filters content by tag, because the client's trust level is
 * known and fixed. A diagnostics destination is host-supplied and usually sends
 * data to another machine, so there is no tag setting that is right for all of
 * them. This sink forwards `mediaType`, `bytes`, `hash`, and `tags` and nothing
 * else, whatever the tags say.
 *
 * `preview` is the field to watch. It is typed as a debugging aid and sits
 * among the metadata, which makes it look like metadata. It is the first
 * characters of the content itself, and it is dropped here like the rest.
 *
 * **The extraction can only ever produce metadata.** It walks a payload looking
 * for objects shaped like a `ContentPart` and copies four named fields off each
 * one. It never copies an object it found, so a payload shape this build has
 * never seen cannot leak through it — the worst a walk that misses something
 * can do is record less than it could have.
 */

import type { ContentHash, ContentPart } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'

/**
 * One piece of content, as its size, type, hash, and tags. Never its bytes.
 *
 * @stable
 */
export interface ContentShape {
  /** `inline`, `ref`, or `dropped` — which of the three a part was. */
  readonly kind: ContentPart['kind']
  readonly mediaType: string
  readonly bytes: number
  readonly hash: ContentHash
  readonly tags: readonly ContentTag[]
}

/**
 * How deep the walk goes before giving up.
 *
 * Payloads are shallow, so this is a guard against a cycle or a hostile shape
 * rather than a real limit. A payload deeper than this records fewer shapes,
 * which costs a line of detail and never correctness.
 */
const MAX_DEPTH = 8

/**
 * The four metadata fields, copied off a part by name.
 *
 * @stable
 */
export function contentShape(part: ContentPart): ContentShape {
  return {
    kind: part.kind,
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags: part.tags,
  }
}

/**
 * Every `ContentPart` anywhere in a payload, as shapes.
 *
 * Payload shapes differ per event type and change between versions, so this
 * recognizes a part by its fields rather than by knowing where one lives. A
 * reader that knew the paths would go quietly blind the first time a payload
 * grew a new place to put content.
 *
 * @internal
 */
export function contentShapes(payload: unknown): readonly ContentShape[] {
  const found: ContentShape[] = []
  collect(payload, found, 0)
  return found
}

function collect(value: unknown, found: ContentShape[], depth: number): void {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collect(item, found, depth + 1)
    return
  }
  if (isContentPart(value)) {
    found.push(contentShape(value))
    // No descent. A part holds its own content and nothing else worth finding,
    // and not descending means `data` is never even visited.
    return
  }
  for (const item of Object.values(value)) collect(item, found, depth + 1)
}

/**
 * Whether an object carries the four fields every `ContentPart` has.
 *
 * `kind` is checked last and against the three known values, so a future
 * variant is recognized as content only if it also carries all the metadata —
 * in which case recording it was right.
 */
function isContentPart(value: object): value is ContentPart {
  const candidate = value as Partial<ContentPart>
  return (
    typeof candidate.mediaType === 'string' &&
    typeof candidate.bytes === 'number' &&
    typeof candidate.hash === 'string' &&
    Array.isArray(candidate.tags) &&
    (candidate.kind === 'inline' || candidate.kind === 'ref' || candidate.kind === 'dropped')
  )
}
