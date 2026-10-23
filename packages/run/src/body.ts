/**
 * A JSON body as the content part an event carries, kept inline or moved to
 * the conversation's blob store once it is too big to ride in the event.
 */

import type { InlineContent, RefContent } from '@rrharvey/whorl-events'
import {
  StreamDestroyedError,
  type ConversationScope,
  type StorageDriver,
} from '@rrharvey/whorl-log'
import { ToolError } from '@rrharvey/whorl-tools'
import { inlineText } from './content.js'

/** Where a body is kept: the conversation it belongs to, and the host's cutoff. */
export interface BodyStore {
  readonly driver: StorageDriver
  readonly scope: ConversationScope
  /**
   * Keep a body in the conversation's blob store when it is longer than this
   * many bytes, and write a reference to it on the event. Unset means the body
   * always rides in the event.
   */
  readonly blobBodiesOver?: number
}

/**
 * What {@link bodyPart} does when the blob it needs cannot be written.
 *
 * `throw` is for a body written before the work it records has happened. A
 * destroyed conversation then refuses with `conversation-deleted`, and any
 * other failure comes back as it was. Putting the text inline instead would
 * write a record the destroy was meant to prevent.
 *
 * `inline` is for a body written after the work, when losing the record over a
 * blob would lose a fact that already happened. So the text rides in the event
 * instead. A conversation destroyed in the meantime still refuses that event,
 * and the caller learns of the destroy there.
 */
export type BlobFailure = 'throw' | 'inline'

const UTF8 = new TextEncoder()

/**
 * A JSON body as the part an event carries. Inline, or a reference once the
 * host's cutoff says the text is too big to ride in an event.
 *
 * Tagged `internal` here and never by the caller, so every body lands with the
 * same tag whatever the caller remembered to do.
 *
 * The blob is written before the event that names it, so a crash leaves a blob
 * nothing points at and never an event pointing at nothing.
 */
export async function bodyPart(
  store: BodyStore,
  text: string,
  options: { readonly onBlobFailure: BlobFailure },
): Promise<InlineContent | RefContent> {
  const inline = inlineText(text, ['internal'], 'application/json')
  if (store.blobBodiesOver === undefined || inline.bytes <= store.blobBodiesOver) return inline
  try {
    const uri = await store.driver.putBlob(store.scope, {
      hash: inline.hash,
      bytes: UTF8.encode(text),
    })
    return {
      kind: 'ref',
      uri,
      mediaType: inline.mediaType,
      bytes: inline.bytes,
      hash: inline.hash,
      tags: inline.tags,
    }
  } catch (error) {
    if (options.onBlobFailure === 'inline') return inline
    if (error instanceof StreamDestroyedError) {
      throw new ToolError(
        'conversation-deleted',
        'the conversation was destroyed, so the body could not be kept',
      )
    }
    throw error
  }
}
