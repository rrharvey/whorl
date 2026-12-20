# @rrharvey/whorl-slots API

Every export of this package, with its signature and the first sentence of its comment.
`pnpm docs:api` writes this file from the code, and `pnpm check` fails when it is out of
date. Do not edit it by hand.
The [reference page](../../docs/reference/api/@rrharvey/whorl-slots.md) has the full comments.

- function `checkOperation(declaration: SlotDeclaration, state: FoldedSlotState, operation: SlotOperation): CheckResult`: Checks one operation against the slot it names, and the state folded so far.
- type `CheckResult`: The answer from `checkOperation`: allowed, or denied with a reason.
- function `emptySlotState(shape: SlotShape): FoldedSlotState`: Returns the contents of a slot that no operation has touched yet.
- type `FoldedSlotState`: The current contents of one slot, built by replaying its operations in order.
- function `foldSlotOperation(state: FoldedSlotState, operation: SlotOperation): FoldedSlotState`: Folds one operation into a slot's state.
- function `foldSlotOperations(shape: SlotShape, operations: readonly SlotOperation[]): FoldedSlotState`: Folds an ordered list of operations, starting from an empty state of the given shape.
- interface `MemberRenderer`: Host code that turns one member into the text the model sees, instead of the framework's default of showing the member's content as it stands.
- type `OnRemoved`: Framework-owned rendering for a member a removal left behind.
- interface `OperationAllowed`: The operation fits the slot and can be applied.
- interface `OperationDenied`: The operation does not fit the slot.
- interface `ParseFailure`: A parse that found problems, with every problem listed.
- type `ParseResult`: The result of parsing untrusted input: the value, or the list of problems.
- function `parseSlotDeclaration(value: unknown): ParseResult<SlotDeclaration>`: Checks a slot's declared config field by field.
- interface `ParseSuccess`: A parse that found no problems, with the checked value.
- interface `RefMemberSlot`: A slot whose members are references a resolver turns into text at assembly.
- interface `RegisterState`: The contents of a register slot, which holds one value at a time.
- interface `RenderableMember`: One member, as a MemberRenderer sees it: what it is showing, and what it is called.
- interface `SetState`: The contents of a set slot, which holds many values, each under its own key.
- interface `SlotBudget`: How many members a `set`-shaped slot may show the model, and which ones leave past that.
- type `SlotDeclaration`: Two variants rather than one interface with an optional `resolver`, so `member` narrows: a slot of references must name the resolver that reads them, and a slot of inline values may not pretend it needs one.
- type `SlotEviction`: Which members leave when a `set` slot has more than its budget allows.
- type `SlotMember`: What a member actually is: a `ref` a resolver reads later, or an inline `value` rendered as recorded.
- type `SlotOperation`: One change to a slot's contents: set, clear, add, or remove.
- type `SlotOrder`: How members are laid out when rendered: in the order they were first added (`insertion`), or by when each was last written (`recency`).
- type `SlotPosition`: Which side of the conversation a slot's members go on in each request.
- type `SlotScope`: Where an operation on this slot may be written.
- type `SlotShape`: Which operations a slot accepts.
- type `SlotTrust`: Who stands behind a slot's content.
- interface `StateAdd`: Set shape: idempotent membership.
- interface `StateClear`: Empties a slot of either shape: a register loses its value, a set loses every member at once.
- interface `StateRemove`: Removes the member stored under `key` from a set slot.
- interface `StateSet`: Register shape: last write on the path wins.
- interface `ValueMemberSlot`: A slot whose members are inline values, rendered as recorded, no resolver.
