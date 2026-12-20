/**
 * ULIDs — 26 characters of Crockford base32: 48 bits of millisecond timestamp,
 * then 80 bits of randomness.
 *
 * Picked over a random UUID because the timestamp comes first, which makes raw
 * log files sort by time and read by eye. `seq` is still what decides order.
 * Two IDs minted in the same millisecond sort arbitrarily, and nothing should
 * care.
 */

import { randomFillSync } from 'node:crypto'
import { type EventId, eventId, type NodeId, nodeId } from './ids.js'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TIME_CHARS = 10
const RANDOM_CHARS = 16
const MAX_TIME_MS = 2 ** 48 - 1

/**
 * Every ULID is exactly this long.
 *
 * @internal
 */
export const ULID_LENGTH = TIME_CHARS + RANDOM_CHARS

function encodeTime(ms: number): string {
  let out = ''
  let remaining = ms
  for (let i = 0; i < TIME_CHARS; i++) {
    const digit = remaining % 32
    out = CROCKFORD.charAt(digit) + out
    remaining = (remaining - digit) / 32
  }
  return out
}

function encodeRandom(): string {
  // One byte per character, five bits used. 256 divides evenly by 32, so
  // masking off the low five bits leaves every character equally likely.
  const bytes = randomFillSync(new Uint8Array(RANDOM_CHARS))
  let out = ''
  for (const byte of bytes) {
    out += CROCKFORD.charAt(byte & 31)
  }
  return out
}

/**
 * Makes a ULID. Tests pass `atMs` to pin the timestamp; real callers leave it
 * alone.
 *
 * @stable
 */
export function ulid(atMs: number = Date.now()): string {
  if (!Number.isInteger(atMs) || atMs < 0 || atMs > MAX_TIME_MS) {
    throw new RangeError(
      `ulid timestamp must be an integer between 0 and ${MAX_TIME_MS}, got ${atMs}`,
    )
  }
  return encodeTime(atMs) + encodeRandom()
}

/**
 * Mints an event ID.
 *
 * @internal
 */
export function newEventId(atMs?: number): EventId {
  return eventId(atMs === undefined ? ulid() : ulid(atMs))
}

/**
 * Mints a conversation tree node ID.
 *
 * A ULID like every other minted id here, so a raw log file still sorts nodes
 * into the order they were written. The tree's shape comes from `parentNodeId`,
 * never from comparing two of these.
 *
 * @internal
 */
export function newNodeId(atMs?: number): NodeId {
  return nodeId(atMs === undefined ? ulid() : ulid(atMs))
}

/**
 * Whether a string is a well-formed ULID: 26 characters of Crockford base 32.
 *
 * @internal
 */
export function isUlid(value: string): boolean {
  if (value.length !== ULID_LENGTH) {
    return false
  }
  for (const char of value) {
    if (!CROCKFORD.includes(char)) {
      return false
    }
  }
  // 48 bits of timestamp packed into 50 bits of base32, so the first character
  // never gets past 7. Anything higher is a time that cannot exist.
  return value < '8'
}

/**
 * Reads back the timestamp a ULID was minted with.
 *
 * @internal
 */
export function ulidTimestamp(value: string): number {
  if (!isUlid(value)) {
    throw new TypeError(`not a ULID: ${value}`)
  }
  let ms = 0
  for (let i = 0; i < TIME_CHARS; i++) {
    ms = ms * 32 + CROCKFORD.indexOf(value.charAt(i))
  }
  return ms
}
