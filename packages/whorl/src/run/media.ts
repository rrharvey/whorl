/**
 * Images and files: storing one a user sends, reading the stored bytes back
 * before a step, and turning a stored part into what the renderer sends.
 *
 * A file always becomes a blob, whatever its size, and its event holds a `ref`
 * to it. The request a step sends holds the bytes themselves, read back from
 * the blob, so the request can be rebuilt from the log alone. A URL or a
 * provider's own file id would leave the content somewhere the log cannot
 * prove.
 */

import type { ContentPart, RefContent } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { AssemblyError } from './policy.js'
import type { RenderedPart } from './render.js'
import { sha256 } from './content.js'

/**
 * A file to send with a message: its bytes, its media type, and the name it
 * goes by.
 *
 * @stable
 */
export interface FileInput {
  readonly data: Uint8Array
  /** Such as `image/png`, `application/pdf` or `text/markdown`. */
  readonly mediaType: string
  /** The file name. OpenAI needs one for a file that is not an image, so give one where you have it. */
  readonly name?: string
}

/**
 * Stores a file as a blob in the conversation and returns the part that names
 * it. Put the part in a message's `parts`.
 *
 * The blob is written first. A message that never gets appended leaves a blob
 * nothing names, which the conversation's deletion collects.
 *
 * @advanced
 */
export async function storeFile(
  driver: StorageDriver,
  scope: ConversationScope,
  file: FileInput,
  tags: readonly ContentTag[],
): Promise<RefContent> {
  const hash = sha256(file.data)
  const uri = await driver.putBlob(scope, { hash, bytes: file.data })
  return {
    kind: 'ref',
    uri,
    mediaType: file.mediaType,
    bytes: file.data.byteLength,
    hash,
    tags,
    ...(file.name === undefined ? {} : { name: file.name }),
  }
}

/**
 * Reads the bytes of every `ref` part in the given messages from the
 * conversation's blob store, keyed by uri. The run loop calls it before each
 * step, and a rebuild calls it the same way.
 *
 * A blob the store does not hold is left out, and the policy then fails the
 * step on that part. Secrets are never read: their value was never stored.
 *
 * @advanced
 */
export async function readRefContent(
  driver: StorageDriver,
  scope: ConversationScope,
  messages: readonly { readonly parts: readonly ContentPart[] }[],
): Promise<ReadonlyMap<string, Uint8Array>> {
  const uris = new Set<string>()
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.kind === 'ref' && !part.tags.includes('secret')) uris.add(part.uri)
    }
  }
  const read = await Promise.all(
    [...uris].map(async (uri) => [uri, await driver.readBlob(scope, uri)] as const),
  )
  const found = new Map<string, Uint8Array>()
  for (const [uri, bytes] of read) {
    if (bytes !== undefined) found.set(uri, bytes)
  }
  return found
}

const UTF8 = new TextDecoder('utf-8', { fatal: false })

/**
 * Whether content of this media type goes to the model as text. Every
 * provider takes text, so a text file never depends on what a provider
 * accepts as a file.
 */
export function isTextMedia(mediaType: string): boolean {
  const type = mediaType.split(';')[0]?.trim().toLowerCase() ?? ''
  return type.startsWith('text/') || type === 'application/json' || type.endsWith('+json')
}

/**
 * A named text file, wrapped in a `<file>` tag so the model can tell the file
 * from the words the user typed. The name is written as a JSON string, and any
 * `</file` inside the text is escaped, so the content cannot close the tag
 * early and pass for something the user said.
 */
export function fileText(name: string, mediaType: string, text: string): string {
  const escaped = text.replaceAll('</file', '&lt;/file')
  return `<file name=${JSON.stringify(name)} type=${JSON.stringify(mediaType)}>\n${escaped}\n</file>`
}

/**
 * What a `ref` part becomes in a request: its text for a text file, and a
 * `media` part holding its bytes for anything else.
 *
 * Throws `unresolvable-ref` when the bytes are not in `refContent`, because
 * sending a placeholder would show the model something that only looks like
 * the content.
 */
export function refPart(
  part: RefContent,
  refContent: ReadonlyMap<string, Uint8Array> | undefined,
): RenderedPart {
  const bytes = refContent?.get(part.uri)
  if (bytes === undefined) {
    throw new AssemblyError(
      'unresolvable-ref',
      `the content at ${part.uri} (${part.mediaType}) could not be read from the conversation`,
    )
  }
  if (isTextMedia(part.mediaType)) {
    const text = UTF8.decode(bytes)
    return {
      kind: 'text',
      text: part.name === undefined ? text : fileText(part.name, part.mediaType, text),
    }
  }
  return {
    kind: 'media',
    mediaType: part.mediaType,
    ...(part.name === undefined ? {} : { name: part.name }),
    data: Buffer.from(bytes).toString('base64'),
    bytes: bytes.byteLength,
  }
}
