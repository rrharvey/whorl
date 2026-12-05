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

import type { ContentPart, Initiator } from '@rrharvey/whorl-events'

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
 * Who stands behind a slot's content.
 *
 * `external` is content the host cannot vouch for: a file, a web page, a
 * ticket, or anything a person or the model wrote. The model is told to read
 * it as information and never to follow instructions inside it.
 *
 * `host` is content the host writes and vouches for, such as settings it keeps
 * about the user. The model is told it may rely on it. Only the host may write
 * to such a slot, so {@link parseSlotDeclaration} refuses `host` on a slot
 * whose `addBy` lets a user or the model add members.
 */
export type SlotTrust = 'external' | 'host'

/**
 * Which side of the conversation a slot's members go on in each request.
 *
 * `before` puts them between the system prompt and the conversation. `after`
 * puts them after the conversation. A slot that holds still from step to step,
 * such as a user's profile, caches best `before`. A slot that changes on most
 * steps, such as a draft the model keeps editing, costs least `after`, because
 * a change there re-sends only what comes after the conversation.
 */
export type SlotPosition = 'before' | 'after'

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

/**
 * One member, as a {@link MemberRenderer} sees it: what it is showing, and what
 * it is called.
 *
 * Deliberately small. A renderer gets the content and the key and nothing else
 * — no clock, no config, no view of the other members — so the same member
 * always comes out the same way.
 */
export interface RenderableMember {
  /** The member's key. Absent for a `register` slot, which holds one unnamed value. */
  readonly key?: string
  /** What to show: the resolver's fresh output for a `ref` member, the recorded value for a `value` one. */
  readonly content: ContentPart
}

/**
 * Host code that turns one member into the text the model sees, instead of the
 * framework's default of showing the member's content as it stands.
 *
 * For a member that reads better as a table row, a diff, or a numbered listing.
 * It follows the same rules a resolver does: same member and same version,
 * always the same text, so the bytes can be built again later from what was
 * pinned.
 *
 * **It has to be synchronous.** This runs while the prompt is being put
 * together, and that code cannot wait for anything. So a renderer cannot read a
 * file or call a service — everything it needs must already be on the member.
 * A resolver may be async only because it runs earlier, on its own.
 */
export interface MemberRenderer {
  /** Written to the assembly record as `id@version`, together with `version`. */
  readonly id: string
  /** Bump it for any change to the text this puts out, so a record names the code that wrote those bytes. */
  readonly version: string
  render(member: RenderableMember): string
  /**
   * Set to `false` by a renderer that cannot promise the same text twice — one
   * that reads a clock, a global, or anything else that is not on the member.
   * Every step it renders is then marked `snapshot-only`: the record still says
   * what went out, but nothing can produce those bytes again.
   */
  readonly reconstructible?: boolean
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
  /**
   * How each member is turned into text. Left out, the framework shows the
   * member's content as it stands.
   *
   * On the base and not on one variant: a slot of inline values wants a table
   * row exactly as much as a slot of references does.
   */
  readonly memberRenderer?: MemberRenderer
  /**
   * Who stands behind the slot's content. Left out, `external`, which is the
   * safe reading for anything a host has not thought about.
   *
   * Set it on the slot, not on each member. Who writes a member does not
   * settle how far its content can be trusted: the host can write a `ref`
   * that points at a page someone else controls.
   */
  readonly trust?: SlotTrust
  /**
   * Which side of the conversation this slot goes on. Left out, the agent's
   * `slotBlockPosition` decides, the same as for every other slot.
   */
  readonly position?: SlotPosition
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
