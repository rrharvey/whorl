/**
 * Where a request's trace id comes from.
 *
 * Every event a request produces carries its `traceId` forever, and diagnostics
 * samples by hashing that id. So minting a fresh one per request means two
 * things: a trace cannot be followed from the service that called us into this
 * one, and a trace sampled upstream may be dropped here for no reason but a
 * different hash. Reading the caller's id fixes both, because the same id
 * hashes to the same decision everywhere.
 *
 * The id is adopted exactly as sent, with no prefix added. The point is that
 * somebody can search two systems for one string and get both halves, and
 * rewriting it would break precisely that.
 *
 * It is also untrusted input on its way into permanent records, which is why
 * the parse below is strict rather than forgiving. A `traceparent` that does
 * not match the W3C shape to the character is ignored and a fresh id minted, so
 * a bad header costs a broken trace link and can never put arbitrary bytes in
 * the log.
 */

import type { IncomingMessage } from 'node:http'
import { traceId, ulid, type TraceId } from '@rharvey/whorl-events'

/** W3C trace context allows lowercase hex only — `A` is a malformed header, not an uppercase one. */
const LOWER_HEX = /^[0-9a-f]+$/
const ALL_ZERO = /^0+$/

function isHex(value: string | undefined, length: number): value is string {
  return value !== undefined && value.length === length && LOWER_HEX.test(value)
}

/**
 * Pulls the 32-character trace id out of a `traceparent` header, or returns
 * undefined if the header is missing or malformed in any way.
 */
export function parseTraceparent(header: string | undefined): string | undefined {
  if (header === undefined) return undefined

  const parts = header.split('-')
  if (parts.length < 4) return undefined
  const [version, trace, parent, flags] = parts

  // `ff` is reserved and never valid. Any other version is readable, because a
  // later one may only append fields — so four fields are read and the rest
  // ignored, while version 00 is exactly four and a fifth makes it malformed.
  if (!isHex(version, 2) || version === 'ff') return undefined
  if (version === '00' && parts.length !== 4) return undefined

  // All-zero ids mean "no trace" rather than a trace whose id is zeroes.
  if (!isHex(trace, 32) || ALL_ZERO.test(trace)) return undefined
  if (!isHex(parent, 16) || ALL_ZERO.test(parent)) return undefined
  if (!isHex(flags, 2)) return undefined

  return trace
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name]
  // Two `traceparent` headers on one request is malformed under the spec, and
  // Node hands those over joined into one string or as an array depending on
  // the header. Either way the parse below rejects it.
  if (Array.isArray(raw)) return undefined
  return raw
}

/**
 * The caller's trace id when it sent a usable one, and a fresh id when it did
 * not. Never throws — an unreadable header is a missing header.
 */
export function traceFromRequest(req: IncomingMessage): TraceId {
  const inbound = parseTraceparent(headerValue(req, 'traceparent'))
  return traceId(inbound ?? `trace_${ulid()}`)
}
