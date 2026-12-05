/**
 * The slot declaration: what a slot is, the fixed set of operations that can
 * change it, and the code that replays and checks those operations.
 *
 * Nothing in this package writes to a log or knows about the conversation
 * history. Reading operations back in the right order, and turning one into
 * a stored event, are done elsewhere — in the conversation and run packages
 * — the same way the tools package describes a tool without knowing how one
 * actually gets called.
 *
 * @packageDocumentation
 */

export type {
  MemberRenderer,
  OnRemoved,
  RefMemberSlot,
  RenderableMember,
  SlotBudget,
  SlotDeclaration,
  SlotEviction,
  SlotOrder,
  SlotPosition,
  SlotScope,
  SlotShape,
  SlotTrust,
  ValueMemberSlot,
} from './declaration.js'

export type {
  SlotMember,
  SlotOperation,
  StateAdd,
  StateClear,
  StateRemove,
  StateSet,
} from './operation.js'

export {
  emptySlotState,
  foldSlotOperation,
  foldSlotOperations,
  type FoldedSlotState,
  type RegisterState,
  type SetState,
} from './fold.js'

export {
  checkOperation,
  type CheckResult,
  type OperationAllowed,
  type OperationDenied,
} from './check.js'

export {
  parseSlotDeclaration,
  type ParseFailure,
  type ParseResult,
  type ParseSuccess,
} from './parse.js'
