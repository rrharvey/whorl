/**
 * The advanced exports that go with `@rharvey/whorl/events`: the parts a provider, a store
 * driver or a custom tool runner builds on. They may change in any minor release,
 * so a host that imports them pins its Whorl version.
 *
 * @packageDocumentation
 */

export { eventId } from './ids.js'
export type { Actor } from './envelope.js'
export { decodeEvent, encodeEvent } from './codec.js'
export { isEventType, type EventStream, type EventType } from './event-types.js'
