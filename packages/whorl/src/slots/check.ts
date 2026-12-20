/**
 * Checks whether an operation is allowed, before anything writes it down.
 *
 * This function only checks — it never writes to a log or talks to a
 * database. That means a denial can be tested on its own, with nothing else
 * set up. A caller runs this first, then records the operation as accepted
 * or denied based on the answer.
 */

import type { SlotDeclaration } from './declaration.js'
import type { FoldedSlotState } from './fold.js'
import type { SlotOperation } from './operation.js'

/**
 * The operation fits the slot and can be applied.
 *
 * @internal
 */
export interface OperationAllowed {
  readonly allowed: true
}

/**
 * The operation does not fit the slot. `reason` says why, in words a model can act on.
 *
 * @internal
 */
export interface OperationDenied {
  readonly allowed: false
  readonly reason: string
}

/**
 * The answer from `checkOperation`: allowed, or denied with a reason.
 *
 * @internal
 */
export type CheckResult = OperationAllowed | OperationDenied

const ADDING_OPS = new Set(['state.set', 'state.add'])
const REMOVING_OPS = new Set(['state.clear', 'state.remove'])

/**
 * Checks one operation against the slot it names, and the state folded so far.
 *
 * @internal
 */
export function checkOperation(
  declaration: SlotDeclaration,
  state: FoldedSlotState,
  operation: SlotOperation,
): CheckResult {
  if (operation.slot !== declaration.name) {
    return {
      allowed: false,
      reason: `operation targets slot "${operation.slot}", not "${declaration.name}"`,
    }
  }
  if (operation.scope !== declaration.scope) {
    return {
      allowed: false,
      reason: `operation scope "${operation.scope}" does not match slot "${declaration.name}"'s declared scope "${declaration.scope}"`,
    }
  }

  // `state.clear` fits any shape. The other three each belong to one.
  const shapeOk =
    operation.op === 'state.clear' ||
    (declaration.shape === 'register' && operation.op === 'state.set') ||
    (declaration.shape === 'set' &&
      (operation.op === 'state.add' || operation.op === 'state.remove'))
  if (!shapeOk) {
    return {
      allowed: false,
      reason: `${operation.op} does not apply to a "${declaration.shape}" slot`,
    }
  }

  if (ADDING_OPS.has(operation.op) && !declaration.addBy.includes(operation.initiator)) {
    return {
      allowed: false,
      reason: `${operation.initiator} may not add to slot "${declaration.name}"`,
    }
  }
  if (REMOVING_OPS.has(operation.op) && !declaration.removeBy.includes(operation.initiator)) {
    return {
      allowed: false,
      reason: `${operation.initiator} may not remove from slot "${declaration.name}"`,
    }
  }

  // A remove names a key, so a key that is not there means the writer is
  // wrong about the state and should hear so. A clear names nothing, so
  // clearing an already-empty slot is fine and gets no such check.
  if (
    operation.op === 'state.remove' &&
    state.shape === 'set' &&
    !state.members.has(operation.key)
  ) {
    return {
      allowed: false,
      reason: `no member "${operation.key}" on slot "${declaration.name}" to remove`,
    }
  }

  // The member's kind has to match what the slot declared: a "ref" slot
  // wants a ref member, a "value" slot wants a value member.
  if (
    (operation.op === 'state.set' || operation.op === 'state.add') &&
    operation.member.kind !== declaration.member
  ) {
    return {
      allowed: false,
      reason: `slot "${declaration.name}" takes a "${declaration.member}" member, not "${operation.member.kind}"`,
    }
  }

  return { allowed: true }
}
