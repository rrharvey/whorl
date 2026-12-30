/**
 * What each step of a run showed the model beside the messages: every slot's
 * members, read off the step's `context.assembled` record.
 *
 * A slot is named state the agent shows the model outside the transcript,
 * such as a user's settings or a profile a hook loads. The record keeps a
 * `value` member's content in full, so its text is in hand. A `ref` member is
 * recorded only as a pointer: which thing, which version, and the hash of the
 * text the resolver made from it. The text itself is never written down.
 *
 * So this asks the agent's own resolver for a `ref` member's text again, and
 * checks the answer's hash against the recorded one. A match means the text
 * shown here is the text the model saw. A mismatch means the source has
 * changed since, and the text shown is what it says now. Without the agent's
 * resolvers, a `ref` member shows its pointer and nothing more.
 */

import type { ContentHash, ContentPart, RunId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import {
  CONTEXT_ASSEMBLED,
  readStream,
  type AgentRunConfig,
  type ContextAssembledPayload,
  type RecordedSlotMember,
  type RenderedSlot,
  type ResolvedSlot,
  type ResolvedSlotMember,
} from '@rharvey/whorl/run'
import { markData, slotMemberText } from '@rharvey/whorl/run/advanced'
import { resolveRestated } from './restated.js'
import { summarizeContent, type ContentSummary } from './shape.js'

/**
 * The agent's slot declarations and the resolvers their `ref` members need.
 *
 * @internal
 */
export type SlotSource = NonNullable<AgentRunConfig['slots']>

/**
 * How a member's text was found.
 *
 * - `recorded`: a `value` member. The record holds its content.
 * - `match`: a `ref` member whose resolver gave back text with the recorded hash.
 * - `drifted`: a `ref` member whose resolver now gives back different text.
 * - `unavailable`: a `ref` member this server cannot read. `reason` says why.
 *
 * @advanced
 */
export type SlotMemberText =
  | {
      readonly status: 'recorded' | 'match'
      readonly content: ContentSummary
      /** The text that went to the model, after the slot's own member renderer if it has one. */
      readonly text: string
    }
  | {
      readonly status: 'drifted'
      readonly content: ContentSummary
      /** What the member reads as now. The model saw something else. */
      readonly text: string
      readonly observedHash: ContentHash
    }
  | { readonly status: 'unavailable'; readonly reason: string }

/**
 * One member of a slot, with its text when it can be found.
 *
 * @advanced
 */
export interface SlotMemberView {
  /** Present for a member of a `set` slot. A `register` slot holds one unnamed value. */
  readonly key?: string
  readonly member: RecordedSlotMember
  readonly shown: SlotMemberText
}

/**
 * One slot as a step recorded it, with its members.
 *
 * @advanced
 */
export interface SlotView {
  readonly slot: string
  /** Which side of the messages this slot went on. */
  readonly position: 'before' | 'after'
  readonly members: readonly SlotMemberView[]
}

/**
 * The slots one step recorded, or why they cannot be shown.
 *
 * @advanced
 */
export type StepSlots =
  | {
      readonly stepIndex: number
      /**
       * Where the agent put its slots: in front of the messages or after them.
       * A slot that declared its own position says so on its own view.
       */
      readonly position: 'before' | 'after'
      readonly slots: readonly SlotView[]
    }
  | { readonly stepIndex: number; readonly unavailable: string }

/**
 * Every slot each step of a run recorded.
 *
 * @advanced
 */
export interface RunSlots {
  readonly runId: RunId
  /** One entry per step that recorded slots. A run that declares none has no entries. */
  readonly steps: readonly StepSlots[]
}

/**
 * Reads every step's slots, and the text of each member where it can be found.
 *
 * @internal
 */
export async function runSlots(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  source?: SlotSource,
): Promise<RunSlots> {
  const events = await readStream(driver, { scope: 'run', ...scope, runId })
  const steps = events.filter((event) => event.type === CONTEXT_ASSEMBLED)
  const reader = slotReader(source)

  const out: StepSlots[] = []
  for (const [stepIndex, assembled] of steps.entries()) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled.payload as ContextAssembledPayload
    if (recipe.slots === undefined) continue
    // Sequential: a step may point back at an earlier step's statement, and
    // a statement may sit in a blob that needs its own read.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const stated = await resolveRestated(driver, scope, events, recipe.slots, (s) => s.slots)
    if (stated === 'unavailable' || stated === undefined) {
      out.push({
        stepIndex,
        unavailable: 'the record points back at a statement this stream does not hold',
      })
      continue
    }
    const position = recipe.slotBlockPosition ?? 'after'
    // oxlint-disable-next-line eslint/no-await-in-loop
    const slots = await Promise.all(stated.map((slot) => reader.view(slot, position)))
    out.push({ stepIndex, position, slots })
  }
  return { runId, steps: out }
}

/** A member's content as its source gives it now, or why there is none. */
type Lookup =
  | { readonly ok: true; readonly content: ContentPart; readonly resolverVersion?: string }
  | { readonly ok: false; readonly reason: string }

/** What a rebuild of one step's slot block can use, or why it cannot be rebuilt. */
export type RecordedSlotsResolved =
  | { readonly ok: true; readonly slots: readonly ResolvedSlot[] }
  | { readonly ok: false; readonly reason: string }

export interface SlotReader {
  /**
   * One slot as the panel shows it: each member's pin and its text, and the
   * side it went on. `position` is where the step put slots that declared none.
   */
  view(slot: RenderedSlot, position: 'before' | 'after'): Promise<SlotView>
  /**
   * The step's slots as assembly had them, ready for `replay`. Refuses when a
   * member cannot be read or its source has changed, because the rebuilt bytes
   * would then differ from the sent ones for a reason that is not a fault in
   * the record.
   */
  resolve(stated: readonly RenderedSlot[]): Promise<RecordedSlotsResolved>
}

type Declaration = SlotSource['declarations'][number]

/**
 * Reads slot members through the agent's resolvers.
 *
 * The same member usually sits in every step of a run. The reader asks the
 * resolver once per member, not once per step, so a long run does not read
 * the same file or row over and over.
 */
export function slotReader(source: SlotSource | undefined): SlotReader {
  const asked = new Map<string, Promise<Lookup>>()
  const declarationOf = (slot: string): Declaration | undefined =>
    source?.declarations.find((each) => each.name === slot)

  const lookup = (slot: string, member: RecordedSlotMember): Promise<Lookup> => {
    const cacheKey = JSON.stringify([slot, member])
    let found = asked.get(cacheKey)
    if (found === undefined) {
      found = lookupMember(slot, member, declarationOf(slot), source)
      asked.set(cacheKey, found)
    }
    return found
  }

  return {
    async view(slot, position) {
      const renderer = declarationOf(slot.slot)?.memberRenderer
      const members = await Promise.all(
        slot.members.map(async ({ key, member }): Promise<SlotMemberView> => {
          const found = await lookup(slot.slot, member)
          return {
            ...(key === undefined ? {} : { key }),
            member,
            shown: shownOf(slot, member, key, found, renderer),
          }
        }),
      )
      return { slot: slot.slot, position: slot.position ?? position, members }
    },

    async resolve(stated) {
      const slots: ResolvedSlot[] = []
      for (const slot of stated) {
        const renderer = declarationOf(slot.slot)?.memberRenderer
        const members: ResolvedSlotMember[] = []
        for (const { key, member } of slot.members) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- cached after the first step
          const found = await lookup(slot.slot, member)
          if (!found.ok) return { ok: false, reason: `slot "${slot.slot}": ${found.reason}` }
          if (member.kind === 'ref' && found.content.hash !== member.contentHash) {
            return {
              ok: false,
              reason: `slot "${slot.slot}" reads differently now than it did at this step, so its bytes cannot be rebuilt`,
            }
          }
          members.push({
            ...(key === undefined ? {} : { key }),
            content: found.content,
            pin: member,
            ...(found.resolverVersion === undefined
              ? {}
              : { resolverVersion: found.resolverVersion }),
          })
        }
        slots.push({
          slot: slot.slot,
          members,
          ...(renderer === undefined ? {} : { memberRenderer: renderer }),
          // From the record, not the declaration. The tag a member went out in
          // is part of the bytes, and the record says which one it was.
          ...(slot.trust === 'host' ? { trust: 'host' as const } : {}),
          // From the record too. Which side a slot went on moves its bytes.
          ...(slot.position === undefined ? {} : { position: slot.position }),
        })
      }
      return { ok: true, slots }
    },
  }
}

/**
 * A member's text as the model read it: the member renderer's text, or the
 * content as it stands, inside the tag the policy wrapped it in. The tag is
 * shown because it is part of what was sent, and a developer reading the panel
 * should see exactly that.
 */
function shownOf(
  slot: RenderedSlot,
  member: RecordedSlotMember,
  key: string | undefined,
  found: Lookup,
  renderer: Declaration['memberRenderer'],
): SlotMemberText {
  if (!found.ok) return { status: 'unavailable', reason: found.reason }
  const content = summarizeContent(found.content)
  const text = markData(
    key ?? slot.slot,
    slotMemberText({ ...(key === undefined ? {} : { key }), content: found.content }, renderer),
    slot.trust ?? 'external',
  )
  if (member.kind === 'value') return { status: 'recorded', content, text }
  if (found.content.hash === member.contentHash) return { status: 'match', content, text }
  return { status: 'drifted', content, text, observedHash: found.content.hash }
}

async function lookupMember(
  slot: string,
  member: RecordedSlotMember,
  declaration: Declaration | undefined,
  source: SlotSource | undefined,
): Promise<Lookup> {
  if (member.kind === 'value') return { ok: true, content: member.value }
  if (source === undefined) {
    return {
      ok: false,
      reason: 'the dev tools were started without the agent, so no resolver can read this member',
    }
  }
  if (declaration === undefined) {
    return { ok: false, reason: `the agent no longer declares a slot named "${slot}"` }
  }
  const resolverId = declaration.resolver
  if (resolverId === undefined) return { ok: false, reason: `slot "${slot}" declares no resolver` }
  const resolver = source.resolvers?.get(resolverId)
  if (resolver === undefined) {
    return { ok: false, reason: `the agent has no resolver named "${resolverId}"` }
  }
  try {
    const content = await resolver.resolve(member.ref, member.versionId, {
      progress: () => {},
    })
    return { ok: true, content, resolverVersion: `${resolver.id}@${resolver.version}` }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `the resolver failed: ${message}` }
  }
}
