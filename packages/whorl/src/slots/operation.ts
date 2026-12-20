/**
 * The four operations a slot can record. This list is fixed — a host can
 * change what a `ref` or a `value` contains, but never add a new kind of
 * operation. If hosts could add operations, code reading an old stream
 * would break the first time it saw one it didn't know.
 *
 * Register and set ship here. A third shape, sequence
 * (`state.insert`/`state.remove_at`), is planned but has no operations yet.
 * Adding it later is safe: older code already knows to skip event types it
 * doesn't recognize.
 */

import type { ContentHash, ContentPart, Initiator } from '../events/index.js'
import type { SlotScope } from './declaration.js'

/**
 * What a member actually is: a `ref` a resolver reads later, or an inline
 * `value` rendered as recorded.
 *
 * A `ref` also carries `versionId`, which says which version of the outside
 * thing it points to. That's needed so we can tell later if the thing
 * changed underneath us. `contentHash` is filled in only when this member
 * came from reading a past record back off the log — a freshly-written
 * operation doesn't have one yet. A `value` needs neither — its content is
 * already fully in the event.
 *
 * @stable
 */
export type SlotMember =
  | {
      readonly kind: 'ref'
      readonly ref: string
      readonly versionId: string
      readonly contentHash?: ContentHash
    }
  | { readonly kind: 'value'; readonly value: ContentPart }

interface SlotOperationBase {
  /** The declared slot this operation targets, by name. */
  readonly slot: string
  /** Must match the slot's declared scope — checked, never chosen independently. */
  readonly scope: SlotScope
  readonly initiator: Initiator
}

/**
 * Register shape: last write on the path wins.
 *
 * @stable
 */
export interface StateSet extends SlotOperationBase {
  readonly op: 'state.set'
  readonly member: SlotMember
}

/**
 * Empties a slot of either shape: a register loses its value, a set loses
 * every member at once. It names no keys, so a writer can empty a set
 * without first reading what it holds.
 *
 * @stable
 */
export interface StateClear extends SlotOperationBase {
  readonly op: 'state.clear'
}

/**
 * Set shape: idempotent membership. `key` is the set-membership identity — a
 * host-supplied string, since only the host knows what makes two adds the
 * same member.
 *
 * @stable
 */
export interface StateAdd extends SlotOperationBase {
  readonly op: 'state.add'
  readonly key: string
  readonly member: SlotMember
}

/**
 * Removes the member stored under `key` from a set slot.
 *
 * @stable
 */
export interface StateRemove extends SlotOperationBase {
  readonly op: 'state.remove'
  readonly key: string
}

/**
 * One change to a slot's contents: set, clear, add, or remove.
 *
 * @stable
 */
export type SlotOperation = StateSet | StateClear | StateAdd | StateRemove
