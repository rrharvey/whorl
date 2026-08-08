/**
 * The one encoder in the system.
 *
 * `driver.ts` in `@rharvey/whorl-log` states the rule it enforces: the framework
 * encodes, so a driver stores bytes and never decodes them. If a second encoder
 * existed, two of them would have to agree forever about a format that is
 * already on disk.
 *
 * JSON, not a binary format. The log is read by eye during development, and
 * every consumer contract in the taxonomy is written in terms of fields a reader
 * may not recognize. JSON gives both for free.
 *
 * No canonicalization. Nothing hashes a whole event record — content hashes
 * cover a `ContentPart`, and `canonicalize` in `@rharvey/whorl-tools` covers
 * tool arguments. Sorting keys here would buy nothing and cost every encode.
 */

import type { WhorlEvent } from './envelope.js'
import { parseEnvelope, type ParseResult } from './parse.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Turns an event into the bytes the log stores. */
export function encodeEvent(event: WhorlEvent): Uint8Array {
  return encoder.encode(JSON.stringify(event))
}

/**
 * Reads bytes back into an event, or reports why it could not.
 *
 * Never throws. A projection folds forward through whatever the log holds, and
 * one unreadable record must not stop it — see the must-ignore contract in
 * the taxonomy's versioning rules. So malformed bytes and malformed JSON come back as issues, the
 * same shape a failed envelope check uses.
 */
export function decodeEvent(bytes: Uint8Array): ParseResult<WhorlEvent> {
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(bytes))
  } catch (error) {
    return { ok: false, issues: [`record is not JSON: ${String(error)}`] }
  }
  return parseEnvelope(parsed)
}
