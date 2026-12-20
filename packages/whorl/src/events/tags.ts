/**
 * Content tags — what a piece of content *is*, never who may see it.
 *
 * Who may see it is a projection's call, and it can change next quarter. The
 * tag goes into a permanent event, so it must not freeze today's audience list
 * in place. Hence `internal`, not `hide-from-client`.
 *
 * The framework applies these at emit. Hosts may make them stricter, never
 * looser.
 *
 * **Untagged means restricted.** Every projection treats content with no tags
 * as sensitive until a tag says otherwise. What absent means has to be settled
 * now, because events written before the list grows are permanent. If untagged
 * meant unrestricted, adding a tag later would hand every early event to the
 * least trusted consumers, and nothing could take it back.
 */

/**
 * Every content tag, in one list. A tag says what a piece of content is, never who may see it.
 *
 * @internal
 */
export const CONTENT_TAGS = [
  /** The user's own words and uploads. */
  'user-content',
  /** Text the model produced for the user. */
  'model-output',
  /** Reasoning, system prompts, scaffolding. */
  'internal',
  /** Tool arguments and results. */
  'tool-io',
  /**
   * Credential-shaped content. Dropped at emit: the metadata and keyed hash get
   * written, the value does not. See `DroppedContent`.
   */
  'secret',
] as const

/**
 * The launch vocabulary. It will grow — PII subtypes, compliance categories —
 * and growing it breaks nothing, because consumers ignore tags they do not
 * recognize.
 *
 * @internal
 */
export type ContentTag = (typeof CONTENT_TAGS)[number]

/**
 * Whether a string is one of Whorl's content tags.
 *
 * @internal
 */
export function isContentTag(value: string): value is ContentTag {
  return (CONTENT_TAGS as readonly string[]).includes(value)
}
