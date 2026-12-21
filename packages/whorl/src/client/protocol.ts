/**
 * The client protocol's version number, and the header that carries it.
 *
 * A client sends `Whorl-Protocol: 1` on every request and every stream
 * connection. The host answers each one with the same header, and repeats the
 * version in the `caught-up` frame. A host that cannot speak the version a
 * request names refuses it with 406 and lists the versions it can speak, so an
 * installed app that fell behind can tell its user to update.
 *
 * The number stays the same for a change every client already ignores: a new
 * field, or a new event type. It goes up for a change an old client would
 * misread: a field removed or renamed, or an event that comes to mean
 * something else.
 *
 * It lives here, beside the projection, because the projection decides what a
 * client sees, and both the host and the reference client depend on this
 * package already.
 */

import type { ContentHash } from '../events/index.js'

/**
 * The version of the client protocol this code speaks.
 *
 * @stable
 */
export const CLIENT_PROTOCOL_VERSION = 1

/**
 * The request and response header that names the protocol version.
 *
 * @stable
 */
export const CLIENT_PROTOCOL_HEADER = 'Whorl-Protocol'

/**
 * The `error` code in the body of a 406 refusal.
 *
 * @internal
 */
export const UNSUPPORTED_PROTOCOL = 'unsupported-protocol'

/**
 * The body of a 406: the refusal code and every version the host can speak.
 *
 * @internal
 */
export interface UnsupportedProtocolBody {
  readonly error: typeof UNSUPPORTED_PROTOCOL
  readonly supported: readonly number[]
}

/**
 * The `data` of the `caught-up` frame: the version this connection speaks.
 *
 * @internal
 */
export interface CaughtUpData {
  readonly protocol: number
}

/**
 * Reads a `Whorl-Protocol` header value. Returns the version, or undefined
 * for a missing header or anything other than a positive whole number written
 * in plain digits.
 *
 * @internal
 */
export function parseProtocolVersion(value: string | null): number | undefined {
  if (value === null) return undefined
  const trimmed = value.trim()
  if (!/^[1-9][0-9]{0,8}$/.test(trimmed)) return undefined
  return Number(trimmed)
}

/**
 * What `POST /conversations/{id}/blobs` answers with: the uri a message names
 * the file by, and what the host measured.
 *
 * @stable
 */
export interface UploadedFile {
  readonly uri: string
  readonly mediaType: string
  readonly bytes: number
  readonly hash: ContentHash
  readonly name?: string
}

/**
 * One entry of a message's `files`: the uri the upload answered with, the
 * media type, and the name.
 *
 * @stable
 */
export interface MessageFile {
  readonly uri: string
  readonly mediaType: string
  readonly name?: string
}
