/**
 * Reads a conversation's declared slots and runs their resolvers, so
 * `decide` has real text to put in the prompt.
 *
 * `decide` can't do this itself — it has to run synchronously, and
 * resolvers are async. So this runs once per step, right before `decide`.
 *
 * There's no cache yet. Every step re-resolves every member. That's a bit
 * wasteful, but it also means every step re-checks that nothing has
 * silently changed — a `ref` whose content moved since it was pinned shows
 * up as drift, not as a step failure. See `SlotMemberDriftedDeviation`.
 */

import type { ConversationWriter } from '@rrharvey/whorl-conversation'
import type { ContentHash, ContentPart, DurableEvent } from '@rrharvey/whorl-events'
import type { StorageDriver } from '@rrharvey/whorl-log'
import type {
  MemberRenderer,
  SlotDeclaration,
  SlotMember,
  SlotPosition,
  SlotTrust,
} from '@rrharvey/whorl-slots'
import type { RecordedSlotMember } from './events.js'
import { AssemblyError } from './policy.js'
import { readStream } from './read.js'
import type { ResolverRegistry } from './resolver.js'
import { foldConversationSlotState, foldRunSlotState, mergeRunEvents } from './state-reader.js'
import type { RunWriter } from './writer.js'

/** The resolver's fresh output didn't match what was pinned when the member was written. */
export interface SlotMemberDrift {
  readonly pinnedHash: ContentHash
  readonly observedHash: ContentHash
}

/** One member of a slot, ready to render. */
export interface ResolvedSlotMember {
  /** Present for a "set" slot's member; absent for a "register" slot's single value. */
  readonly key?: string
  /** The text (or other content) to show the model. Always the fresh resolver output, even when it drifted. */
  readonly content: ContentPart
  /** What to record on `context.assembled` for this member — the pin as written, unchanged by drift. */
  readonly pin: RecordedSlotMember
  /** `id@version` of the resolver that produced `content`. Absent for a `value` member — no resolver ran. */
  readonly resolverVersion?: string
  /** Set when the resolver's output no longer matches the pin. See `SlotMemberDriftedDeviation`. */
  readonly drift?: SlotMemberDrift
}

/**
 * What a slot's declared budget kept out of this step's prompt.
 *
 * A count, not the keys. This is written to a permanent event on every step a
 * slot stays over, so its size must not grow with the slot: a thousand members
 * against a budget of twenty would put nine hundred and eighty names on every
 * step of every run. Which members those were is the oldest `evictedCount` of
 * the slot's membership at this step's head, so anyone folding the tree can
 * name them — the same fold a rebuild already has to do.
 */
export interface SlotBudgetEviction {
  readonly maxMembers: number
  readonly evictedCount: number
}

/** One slot with its members resolved to content, ready to render into the model's context. */
export interface ResolvedSlot {
  readonly slot: string
  /** In render order. Empty means the slot has nothing in it right now. */
  readonly members: readonly ResolvedSlotMember[]
  /** Set when the slot holds more members than its declared budget renders. */
  readonly budgetEviction?: SlotBudgetEviction
  /**
   * The declaration's own way of turning each member into text, copied here so
   * `decide` never has to hold the declaration.
   *
   * Absent when the slot declares none, which means the member's content goes
   * out as it stands.
   */
  readonly memberRenderer?: MemberRenderer
  /**
   * The declaration's trust, copied here for the same reason. Absent means
   * `external`, the same default the declaration has.
   */
  readonly trust?: SlotTrust
  /**
   * The declaration's position, copied here for the same reason. Absent means
   * the agent's `slotBlockPosition` decides.
   */
  readonly position?: SlotPosition
}

/** A `value` member needs no resolver — its content and its pin are the same thing. */
function resolvedValueMember(value: ContentPart, key: string | undefined): ResolvedSlotMember {
  return { ...(key === undefined ? {} : { key }), content: value, pin: { kind: 'value', value } }
}

async function resolveRefMember(
  declaration: SlotDeclaration,
  resolvers: ResolverRegistry,
  ref: string,
  versionId: string,
  pinnedHash: ContentHash | undefined,
  key: string | undefined,
): Promise<ResolvedSlotMember> {
  const resolverId = declaration.resolver
  if (resolverId === undefined) {
    throw new AssemblyError(
      'no-resolver-declared',
      `slot "${declaration.name}" has a ref member but declares no resolver`,
    )
  }
  const resolver = resolvers.get(resolverId)
  if (resolver === undefined) {
    throw new AssemblyError('unknown-resolver', `no resolver registered for id "${resolverId}"`)
  }
  // A normal write always pins a hash — `state-writer.ts` sets it or refuses
  // to write at all. This only fires on a record `state-reader.ts` accepted
  // (it has a `ref` and a `versionId`) but whose `contentHash` was missing
  // or unreadable, which reading is deliberately lenient about.
  if (pinnedHash === undefined) {
    throw new AssemblyError(
      'unpinned-ref-member',
      `slot "${declaration.name}" has a ref member with no recorded hash to check against`,
    )
  }
  const content = await resolver.resolve(ref, versionId)
  const drift =
    content.hash === pinnedHash
      ? {}
      : { drift: { pinnedHash, observedHash: content.hash } satisfies SlotMemberDrift }
  return {
    ...(key === undefined ? {} : { key }),
    content,
    pin: { kind: 'ref', ref, versionId, contentHash: pinnedHash },
    resolverVersion: `${resolver.id}@${resolver.version}`,
    ...drift,
  }
}

/**
 * Only "insertion" order works so far. The other two can be declared and are
 * refused here, and they are refused for different reasons.
 *
 * "recency" is unbuilt: the fold keeps members in the order they were first
 * added and nothing records when each was last written, and which end of the
 * prompt the most recent member belongs at is undecided.
 *
 * "rank" is not merely unbuilt. It names a member field to sort by, and a
 * member has no such field to name — it is a ref and a version, or a piece of
 * content whose fields are its media type, size, hash and tags. Building it
 * means first deciding where a host writes a rank down, which is a new field on
 * a permanent event.
 */
function checkOrderSupported(declaration: SlotDeclaration): void {
  const order = declaration.order
  if (order === undefined || order.kind === 'insertion') return
  const why =
    order.kind === 'rank' ? 'which has no member field to sort by yet' : 'which is not built yet'
  throw new AssemblyError(
    'unsupported-slot-order',
    `slot "${declaration.name}" declares order "${order.kind}", ${why}`,
  )
}

/**
 * Splits a set slot's members into the ones its budget renders and the ones it
 * does not. `evict: 'oldest'` keeps the last `maxMembers` added, and the fold
 * hands members back in the order they were added, so those are the tail.
 *
 * Done before any resolver runs. A member that will not be shown should not
 * cost a resolver call, and with no budget applied a slot that grew to a
 * thousand members would run a thousand resolvers every step to render twenty.
 *
 * An evicted member is still a member: it is in the slot, it just did not fit
 * this step, and it comes back the moment something newer is removed. That is
 * a different thing from a member somebody took out, which is what `onRemoved`
 * describes, so nothing here renders a tombstone.
 *
 * This is why a budget eviction is not replayed from its record the way an
 * evicted message is. The trim happens here, before the assembly policy sees
 * anything, so `replay` gets a list that is already short and has nothing to
 * apply — it re-decides the trim instead. Rebuilding a step's bytes exactly
 * therefore needs the declaration's `maxMembers` to be what it was, which is
 * the same narrower guarantee slots already take by pinning a ref instead of
 * recording its text.
 */
function applyBudget(
  declaration: SlotDeclaration,
  members: ReadonlyMap<string, SlotMember>,
): {
  readonly kept: readonly (readonly [string, SlotMember])[]
  readonly evictedCount: number
} {
  const entries = [...members]
  const budget = declaration.budget
  const over = budget === undefined ? 0 : entries.length - budget.maxMembers
  if (over <= 0) return { kept: entries, evictedCount: 0 }
  return { kept: entries.slice(over), evictedCount: over }
}

/** Resolves one declared slot's current members, in render order. */
async function resolveSlot(
  declaration: SlotDeclaration,
  resolvers: ResolverRegistry,
  tree: ConversationWriter['tree'],
  viewpoint: ConversationWriter['head'],
  events: readonly DurableEvent[],
  runEvents: readonly DurableEvent[],
): Promise<ResolvedSlot> {
  checkOrderSupported(declaration)
  // Worked out once and put on every return below, so a slot that comes back
  // empty carries the same renderer and trust a full one does.
  const copied = {
    ...(declaration.memberRenderer === undefined
      ? {}
      : { memberRenderer: declaration.memberRenderer }),
    ...(declaration.trust === undefined || declaration.trust === 'external'
      ? {}
      : { trust: declaration.trust }),
    ...(declaration.position === undefined ? {} : { position: declaration.position }),
  }
  const state =
    declaration.scope === 'conversation'
      ? foldConversationSlotState(tree, viewpoint, declaration, events)
      : foldRunSlotState(tree, viewpoint, declaration, runEvents)

  if (state.shape === 'register') {
    if (state.value === undefined) return { slot: declaration.name, members: [], ...copied }
    const member =
      state.value.kind === 'value'
        ? resolvedValueMember(state.value.value, undefined)
        : await resolveRefMember(
            declaration,
            resolvers,
            state.value.ref,
            state.value.versionId,
            state.value.contentHash,
            undefined,
          )
    return { slot: declaration.name, members: [member], ...copied }
  }

  const { kept, evictedCount } = applyBudget(declaration, state.members)
  const budgetEviction =
    evictedCount === 0 || declaration.budget === undefined
      ? {}
      : { budgetEviction: { maxMembers: declaration.budget.maxMembers, evictedCount } }

  const members: ResolvedSlotMember[] = []
  for (const [key, member] of kept) {
    if (member.kind === 'value') {
      members.push(resolvedValueMember(member.value, key))
      continue
    }
    // One member at a time, kept simple. Not a performance-critical path yet.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const resolved = await resolveRefMember(
      declaration,
      resolvers,
      member.ref,
      member.versionId,
      member.contentHash,
      key,
    )
    members.push(resolved)
  }
  return { slot: declaration.name, members, ...budgetEviction, ...copied }
}

/**
 * Resolves every declared slot for the conversation `conversation` is open
 * on, at its current head.
 *
 * `run` is optional so a conversation-only caller — every declared slot
 * scoped `conversation` — needs nothing new. It matters only for a
 * declaration scoped `run` or `local`, which folds from the run's own
 * stream instead; passing no `run` while declaring one of those resolves it
 * as empty rather than failing, the same lenient posture the fold takes
 * everywhere else.
 */
export async function resolveTurnSlots(
  declarations: readonly SlotDeclaration[],
  resolvers: ResolverRegistry,
  driver: StorageDriver,
  conversation: ConversationWriter,
  run?: RunWriter,
): Promise<readonly ResolvedSlot[]> {
  if (declarations.length === 0) return []
  const events = await readStream(driver, conversation.stream)
  const needsRunEvents = run !== undefined && declarations.some((d) => d.scope !== 'conversation')
  const runEvents = needsRunEvents
    ? mergeRunEvents(await readStream(driver, run.stream), run.ownEvents)
    : []
  const resolved: ResolvedSlot[] = []
  for (const declaration of declarations) {
    // One slot at a time, same as above.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const slot = await resolveSlot(
      declaration,
      resolvers,
      conversation.tree,
      conversation.head,
      events,
      runEvents,
    )
    resolved.push(slot)
  }
  return resolved
}
