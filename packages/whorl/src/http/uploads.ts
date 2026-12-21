/**
 * Files a client uploads before it sends them with a message: which ones a
 * host takes, and how a message's `files` become content parts.
 *
 * A client uploads a file's bytes on their own, and the host stores them as a
 * blob in the conversation. The message then names the blob by its uri. The
 * host reads the blob back to measure and hash it, so a message can never
 * claim a size or a hash the bytes do not have.
 */

import type { MessageFile } from '../client/protocol.js'
import type { RefContent } from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { sha256 } from '../run/content.js'

/**
 * Which files a host takes from a client.
 *
 * @stable
 */
export interface UploadOptions {
  /** The largest file, in bytes. Defaults to 20 MiB. */
  readonly maxBytes?: number
  /**
   * The media types a client may upload, such as `image/png`. An entry ending
   * in `/*`, such as `image/*`, takes every type under it. Defaults to
   * {@link DEFAULT_UPLOAD_MEDIA_TYPES}.
   */
  readonly mediaTypes?: readonly string[]
  /** The most files one message may carry. Defaults to 20. */
  readonly maxFiles?: number
}

/**
 * The media types a host takes when `uploads.mediaTypes` is unset: the four
 * image types every provider reads, PDF, and plain text, Markdown, CSV and
 * JSON. HTML and SVG are left out, because a browser runs the scripts inside
 * them.
 *
 * @stable
 */
export const DEFAULT_UPLOAD_MEDIA_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]

/** The default for `uploads.maxBytes`: 20 MiB. */
const DEFAULT_UPLOAD_MAX_BYTES = 20 * 1024 * 1024
const DEFAULT_MAX_FILES = 20
/** A file name longer than this is refused, so one request cannot write a page of text into a name. */
const MAX_NAME_LENGTH = 255

/**
 * The upload settings with every default filled in.
 *
 * @internal
 */
export interface UploadPolicy {
  readonly maxBytes: number
  readonly maxFiles: number
  accepts(mediaType: string): boolean
}

/**
 * Fills in the defaults and checks the settings once, when the host is made.
 *
 * @internal
 */
export function uploadPolicy(options: UploadOptions | undefined): UploadPolicy {
  const maxBytes = options?.maxBytes ?? DEFAULT_UPLOAD_MAX_BYTES
  const maxFiles = options?.maxFiles ?? DEFAULT_MAX_FILES
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError(`uploads.maxBytes must be a positive whole number, got ${maxBytes}`)
  }
  if (!Number.isInteger(maxFiles) || maxFiles < 1) {
    throw new TypeError(`uploads.maxFiles must be a positive whole number, got ${maxFiles}`)
  }
  const listed = (options?.mediaTypes ?? DEFAULT_UPLOAD_MEDIA_TYPES).map((entry) =>
    entry.toLowerCase(),
  )
  for (const entry of listed) {
    if (!/^[a-z0-9.+-]+\/(\*|[a-z0-9.+-]+)$/.test(entry)) {
      throw new TypeError(`uploads.mediaTypes has "${entry}", which is not a media type`)
    }
  }
  const exact = new Set(listed.filter((entry) => !entry.endsWith('/*')))
  const families = listed.filter((entry) => entry.endsWith('/*')).map((entry) => entry.slice(0, -1))
  return {
    maxBytes,
    maxFiles,
    accepts: (mediaType) =>
      exact.has(mediaType) || families.some((family) => mediaType.startsWith(family)),
  }
}

/**
 * A media type with any parameters and case taken off, so `Text/Plain;
 * charset=utf-8` reads as `text/plain`. `undefined` for anything that is not
 * a media type.
 *
 * @internal
 */
export function bareMediaType(value: string | null | undefined): string | undefined {
  const type = value?.split(';')[0]?.trim().toLowerCase()
  if (type === undefined || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type)) return undefined
  return type
}

/**
 * Checks a file name a client gave: printable, with no path in it, and not too
 * long. `undefined` passes, because a name is optional.
 *
 * @internal
 */
export function checkFileName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined
  if (name.length === 0 || name.length > MAX_NAME_LENGTH)
    return 'a file name is 1 to 255 characters'
  // oxlint-disable-next-line no-control-regex -- control characters are what this refuses
  if (/[\u0000-\u001f\u007f/\\]/.test(name)) {
    return 'a file name holds no control characters, slashes or backslashes'
  }
  return undefined
}

/**
 * Turns a message's `files` into content parts, reading each blob back from
 * the conversation to measure and hash it. Answers a reason instead when a
 * file is refused: a type the host does not take, or a uri the conversation
 * holds no blob for.
 *
 * @internal
 */
export async function messageFileParts(
  driver: StorageDriver,
  scope: ConversationScope,
  files: readonly MessageFile[],
  policy: UploadPolicy,
): Promise<
  | { readonly ok: true; readonly parts: readonly RefContent[] }
  | { readonly ok: false; readonly reason: string }
> {
  if (files.length > policy.maxFiles) {
    return { ok: false, reason: `a message carries at most ${policy.maxFiles} files` }
  }
  const parts: RefContent[] = []
  for (const file of files) {
    const mediaType = bareMediaType(file.mediaType)
    if (mediaType === undefined || !policy.accepts(mediaType)) {
      return { ok: false, reason: `this host does not take ${file.mediaType} files` }
    }
    const badName = checkFileName(file.name)
    if (badName !== undefined) return { ok: false, reason: badName }
    // One at a time, and only as many as the message names: at most `maxFiles`.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const bytes = await driver.readBlob(scope, file.uri)
    if (bytes === undefined) {
      return { ok: false, reason: `${file.uri} was not uploaded to this conversation` }
    }
    parts.push({
      kind: 'ref',
      uri: file.uri,
      mediaType,
      bytes: bytes.byteLength,
      hash: sha256(bytes),
      tags: ['user-content'],
      ...(file.name === undefined ? {} : { name: file.name }),
    })
  }
  return { ok: true, parts }
}

/**
 * Reads a message's optional `files` field off a parsed body. `undefined`
 * when it is absent, and a reason when it is malformed.
 *
 * @internal
 */
export function readMessageFiles(fields: Record<string, unknown>): readonly MessageFile[] | string {
  const value = fields['files']
  if (value === undefined) return []
  if (!Array.isArray(value)) return '"files" must be a list'
  const files: MessageFile[] = []
  for (const entry of value as readonly unknown[]) {
    if (!isRecord(entry)) return 'each of "files" is an object with "uri" and "mediaType"'
    const { uri, mediaType, name } = entry
    if (typeof uri !== 'string' || uri === '' || typeof mediaType !== 'string') {
      return 'each of "files" is an object with "uri" and "mediaType"'
    }
    if (name !== undefined && typeof name !== 'string') return '"name" in "files" must be a string'
    files.push({ uri, mediaType, ...(name === undefined ? {} : { name }) })
  }
  return files
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
