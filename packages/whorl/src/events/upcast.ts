/**
 * Brings a stored event up to the shape this build reads.
 *
 * Stored events are never rewritten. When a payload changes shape, the version
 * its type writes goes up, and the change is made here as the old event is
 * read. So every reader works with one shape, and a conversation written by an
 * earlier build reads the same as one written today.
 */

import type { WhorlEvent } from './envelope.js'

/**
 * The event in its current shape. An event that is already current comes back
 * as the same object.
 *
 * `context.assembled` version 1 held its model settings under `sampling`.
 * Version 2 holds the same value under `modelSettings`. The key keeps its place
 * and every other field is carried over untouched.
 *
 * @internal
 */
export function upcastEvent(event: WhorlEvent): WhorlEvent {
  if (event.type !== 'context.assembled' || event.v !== 1) return event
  // The envelope check already made sure the payload is an object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const payload = event.payload as Readonly<Record<string, unknown>>
  return { ...event, v: 2, payload: renameKey(payload, 'sampling', 'modelSettings') }
}

/**
 * A copy of the object with one key renamed in place, so the other keys keep
 * their order. An object without the key comes back as it is.
 *
 * @internal
 */
export function renameKey(
  value: Readonly<Record<string, unknown>>,
  from: string,
  to: string,
): Readonly<Record<string, unknown>> {
  if (!Object.hasOwn(value, from)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [key === from ? to : key, held]),
  )
}
