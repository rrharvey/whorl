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

/**
 * The `error` code in the body of a 403 from the host's `canAccess` check.
 *
 * @internal
 */
export const ACCESS_DENIED = 'access-denied'

/**
 * The `error` code in the body of a 400 to a message that calls a skill the
 * agent does not have, or one a person may not call.
 *
 * @internal
 */
export const UNKNOWN_SKILL = 'unknown-skill'

/**
 * One skill a person may call, in the list `GET /conversations/{id}/skills`
 * answers with. Pass its `name` in a message's `skills` to call it.
 *
 * @stable
 */
export interface SkillListItem {
  readonly name: string
  readonly description: string
  /** What to type after the name, such as `[issue number]`, to show beside it in a menu. */
  readonly argumentHint?: string
}

/**
 * What `GET /conversations/{id}/skills` answers with.
 *
 * @internal
 */
export interface SkillList {
  readonly skills: readonly SkillListItem[]
}

/**
 * One conversation in the list `GET /conversations` answers with.
 *
 * @stable
 */
export interface ConversationListItem {
  readonly conversationId: string
  /** The start of the first user message, on one line. Absent when it has no text. */
  readonly preview?: string
  /** When the conversation started, in milliseconds since the epoch. */
  readonly startedAt: number
  /** When it last changed, in milliseconds since the epoch. */
  readonly lastActivity: number
  readonly archived: boolean
  /** The agent the conversation belongs to, on a host whose agents have names. */
  readonly agent?: string
}

/**
 * One page of the conversation list, most recently active first.
 *
 * @stable
 */
export interface ConversationListPage {
  readonly conversations: readonly ConversationListItem[]
  /**
   * Send it back as `cursor` for the next page. Absent on the last page. A
   * page can be short, or empty, and still have one.
   */
  readonly nextCursor?: string
}
