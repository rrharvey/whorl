/**
 * Builds a slot's current state by replaying its operations in order.
 *
 * This never throws and never skips an operation because something looks
 * wrong. If an operation doesn't match the slot's shape — a `state.add` on a
 * register slot, say — it is just ignored. Rejecting a bad operation happens
 * earlier, in `checkOperation`, before it is ever recorded. By the time an
 * operation reaches this file it is already a permanent fact, and a replay
 * that refused to read part of that fact could never rebuild it the same
 * way twice.
 *
 * This file also does not decide which operations to replay for a given
 * point in the conversation — for example, leaving out operations from a
 * branch nobody is on anymore. It only combines whatever ordered list of
 * operations it is handed; picking that list is the caller's job.
 */

import type { SlotShape } from './declaration.js'
import type { SlotMember, SlotOperation } from './operation.js'

/**
 * The contents of a register slot, which holds one value at a time.
 *
 * @stable
 */
export interface RegisterState {
  readonly shape: 'register'
  readonly value: SlotMember | undefined
}

/**
 * The contents of a set slot, which holds many values, each under its own key.
 *
 * @stable
 */
export interface SetState {
  readonly shape: 'set'
  /** Insertion order, since that is what a `Map` already preserves for `insertion` ordering. */
  readonly members: ReadonlyMap<string, SlotMember>
}

/**
 * The current contents of one slot, built by replaying its operations in order.
 *
 * @stable
 */
export type FoldedSlotState = RegisterState | SetState

/**
 * Returns the contents of a slot that no operation has touched yet.
 *
 * @internal
 */
export function emptySlotState(shape: SlotShape): FoldedSlotState {
  return shape === 'register'
    ? { shape: 'register', value: undefined }
    : { shape: 'set', members: new Map() }
}

/**
 * Folds one operation into a slot's state. Returns the state unchanged when the operation's shape does not match.
 *
 * @internal
 */
export function foldSlotOperation(
  state: FoldedSlotState,
  operation: SlotOperation,
): FoldedSlotState {
  switch (operation.op) {
    case 'state.set':
      if (state.shape !== 'register') return state
      return { shape: 'register', value: operation.member }
    case 'state.clear':
      // Applies to both shapes: a register loses its value, a set loses
      // every member at once.
      return emptySlotState(state.shape)
    case 'state.add': {
      if (state.shape !== 'set') return state
      const members = new Map(state.members)
      members.set(operation.key, operation.member)
      return { shape: 'set', members }
    }
    case 'state.remove': {
      if (state.shape !== 'set') return state
      if (!state.members.has(operation.key)) return state
      const members = new Map(state.members)
      members.delete(operation.key)
      return { shape: 'set', members }
    }
    default:
      return state
  }
}

/**
 * Folds an ordered list of operations, starting from an empty state of the given shape.
 *
 * @internal
 */
export function foldSlotOperations(
  shape: SlotShape,
  operations: readonly SlotOperation[],
): FoldedSlotState {
  return operations.reduce(foldSlotOperation, emptySlotState(shape))
}
