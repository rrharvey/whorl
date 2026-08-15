/**
 * The slot declaration — what a host writes down before it can use a slot.
 *
 * A slot is a named piece of state that gets shown to the model right now,
 * separate from the permanent message history. A host describes a slot with
 * plain settings here (its shape, who can change it, and so on) instead of
 * writing code for it. That is what lets the framework enforce budgets,
 * evict members, check permissions, and render removals the same way for
 * every slot, without knowing what any particular slot is for.
 *
 * This file does not say how a `ref` member's text gets read. That part is
 * defined later, once there is a resolver to check it against.
 */

import type { Initiator } from '@rharvey/whorl-events'

/**
 * Which operations a slot accepts. `register` is last-write-wins
 * (`state.set`); `set` is idempotent membership
 * (`state.add`/`state.remove`). `state.clear` empties a slot of either
 * shape. `sequence` — ordered, positional operations — is a documented
 * third shape with no operations shipped for it yet; declared ordering
 * covers the pressure that was driving it.
 */
export type SlotShape = 'register' | 'set'

/** Where an operation on this slot may be written. Fixed on the declaration, not chosen per write. */
export type SlotScope = 'conversation' | 'run' | 'local'

/** Framework-owned rendering for a member a removal left behind. */
export type OnRemoved = 'tombstone' | 'silent'

/**
 * How members are laid out when rendered. `insertion` and `recency` need no
 * further detail. `rank` names the member field the framework's ordering
 * policy sorts by; the policy itself is framework code, so it is what gets a
 * version, not this declaration.
 *
 * Only `insertion` is applied at assembly today, and `rank` cannot be applied
 * at all until something decides where a rank number is written — a member is a
 * ref and a version, or a piece of content, and neither carries a field a host
 * could put one in. See `checkOrderSupported` in `packages/run`.
 */
export type SlotOrder =
  | { readonly kind: 'insertion' }
  | { readonly kind: 'recency' }
  | { readonly kind: 'rank'; readonly field: string }

/**
 * Which members leave when a `set` slot has more than its budget allows.
 *
 * `oldest` keeps the last `maxMembers` that were added and drops the rest, so
 * the slot is a window on the newest ones. It is the only one there is,
 * because the order members were added is the only thing the fold knows about
 * when they arrived.
 *
 * A least-recently-used ordering is the obvious second one, and it is missing
 * the same fact `recency` render ordering is missing: nothing records when a
 * member was last written.
 */
export type SlotEviction = 'oldest'

/**
 * How many members a `set`-shaped slot may show the model, and which ones
 * leave past that.
 *
 * This bounds what is rendered, not what is stored. Every accepted operation
 * stays on the log and every step folds all of them; the budget only decides
 * how many of the members that fold produces reach the prompt.
 *
 * A `register` slot holds a single value, so a budget on one would mean
 * nothing. {@link parseSlotDeclaration} refuses that pairing.
 */
export interface SlotBudget {
  readonly maxMembers: number
  readonly evict: SlotEviction
}

interface SlotDeclarationBase {
  /** Stable across versions. Renaming a slot orphans every operation naming it. */
  readonly name: string
  readonly shape: SlotShape
  readonly order?: SlotOrder
  readonly scope: SlotScope
  /** Which initiators may add or set a member. Checked by {@link checkOperation}. */
  readonly addBy: readonly Initiator[]
  /** Which initiators may remove or clear a member. */
  readonly removeBy: readonly Initiator[]
  readonly budget?: SlotBudget
  readonly onRemoved: OnRemoved
}

/**
 * A slot whose members are references a resolver turns into text at assembly.
 *
 * The resolver id is required here because the declaration is what wires a
 * `ref` member to the code that renders it — there is no other place that
 * pairing is recorded.
 */
export interface RefMemberSlot extends SlotDeclarationBase {
  readonly member: 'ref'
  readonly resolver: string
}

/** A slot whose members are inline values, rendered as recorded, no resolver. */
export interface ValueMemberSlot extends SlotDeclarationBase {
  readonly member: 'value'
  readonly resolver?: never
}

/**
 * Two variants rather than one interface with an optional `resolver`, so
 * `member` narrows: a slot of references must name the resolver that reads
 * them, and a slot of inline values may not pretend it needs one.
 */
export type SlotDeclaration = RefMemberSlot | ValueMemberSlot
