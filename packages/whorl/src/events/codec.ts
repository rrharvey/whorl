/**
 * The one encoder in the system.
 *
 * `driver.ts` in `@rharvey/whorl/log` states the rule it enforces: the framework
 * encodes, so a driver stores bytes and never decodes them. If a second encoder
 * existed, two of them would have to agree forever about a format that is
 * already on disk.
 *
 * JSON, not a binary format. The log is read by eye during development, and
 * readers are expected to skip fields they don't recognize, since new fields
 * get added over time and old code must keep working when it meets one it
 * wasn't built for. JSON's self-describing key-value objects give both of
 * those for free: a human can read the file, and a reader can pick out the
 * fields it knows and ignore the rest without any special handling.
 *
 * No canonicalization. Nothing hashes a whole event record — content hashes
 * cover a `ContentPart`, and `canonicalize` in `@rharvey/whorl/tools` covers
 * tool arguments. Sorting keys here would buy nothing and cost every encode.
 */

import type { WhorlEvent } from './envelope.js'
import { parseEnvelope, type ParseResult } from './parse.js'
import { upcastEvent } from './upcast.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/**
 * Turns an event into the bytes the log stores.
 *
 * @advanced
 */
export function encodeEvent(event: WhorlEvent): Uint8Array {
  return encoder.encode(JSON.stringify(event))
}

/**
 * Reads bytes back into an event, or reports why it could not. A stored
 * event whose payload has an older version number comes back in the current
 * shape, so a caller handles one shape per type.
 *
 * Never throws. A projection reads through the whole log in order to build up
 * its state, and one bad record must not crash that process partway through.
 * So malformed bytes and malformed JSON come back as issues instead of a
 * thrown error, in the same `{ ok: false, issues }` shape a failed envelope
 * check uses.
 *
 * @advanced
 */
export function decodeEvent(bytes: Uint8Array): ParseResult<WhorlEvent> {
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(bytes))
  } catch {
    // The parser's own message quotes the text it was given, and issues reach
    // diagnostics, which never sends content. So the issue says only this much.
    return { ok: false, issues: ['record is not JSON'] }
  }
  const checked = parseEnvelope(parsed)
  return checked.ok ? { ok: true, value: upcastEvent(checked.value) } : checked
}
