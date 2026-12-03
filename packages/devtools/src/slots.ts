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

import type { ContentHash, ContentPart, RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import {
  CONTEXT_ASSEMBLED,
  readStream,
  slotMemberText,
  type AgentRunConfig,
  type ContextAssembledPayload,
  type RecordedSlotMember,
  type RenderedSlot,
} from '@rrharvey/whorl-run'
import { resolveRestated } from './context.js'
import { summarizeContent, type ContentSummary } from './shape.js'

/** The agent's slot declarations and the resolvers their `ref` members need. */
export type SlotSource = NonNullable<AgentRunConfig['slots']>

/**
 * How a member's text was found.
 *
 * - `recorded`: a `value` member. The record holds its content.
 * - `match`: a `ref` member whose resolver gave back text with the recorded hash.
 * - `drifted`: a `ref` member whose resolver now gives back different text.
 * - `unavailable`: a `ref` member this server cannot read. `reason` says why.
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

export interface SlotMemberView {
  /** Present for a member of a `set` slot. A `register` slot holds one unnamed value. */
  readonly key?: string
  readonly member: RecordedSlotMember
  readonly shown: SlotMemberText
}

export interface SlotView {
  readonly slot: string
  readonly members: readonly SlotMemberView[]
}

export type StepSlots =
  | {
      readonly stepIndex: number
      /** Whether the slot block went in front of the messages or after them. */
      readonly position: 'before' | 'after'
      readonly slots: readonly SlotView[]
    }
  | { readonly stepIndex: number; readonly unavailable: string }

export interface RunSlots {
  readonly runId: RunId
  /** One entry per step that recorded slots. A run that declares none has no entries. */
  readonly steps: readonly StepSlots[]
}

/** Reads every step's slots, and the text of each member where it can be found. */
export async function runSlots(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  source?: SlotSource,
): Promise<RunSlots> {
  const events = await readStream(driver, { scope: 'run', ...scope, runId })
  const steps = events.filter((event) => event.type === CONTEXT_ASSEMBLED)
  // The same member usually sits in every step of a run. Asking its resolver
  // once per member, not once per step, keeps a long run from reading the
  // same file or row over and over.
  const asked = new Map<string, Promise<SlotMemberText>>()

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
    // oxlint-disable-next-line eslint/no-await-in-loop
    const slots = await Promise.all(stated.map((slot) => viewSlot(slot, source, asked)))
    out.push({ stepIndex, position: recipe.slotBlockPosition ?? 'after', slots })
  }
  return { runId, steps: out }
}

async function viewSlot(
  slot: RenderedSlot,
  source: SlotSource | undefined,
  asked: Map<string, Promise<SlotMemberText>>,
): Promise<SlotView> {
  const declaration = source?.declarations.find((each) => each.name === slot.slot)
  const members = await Promise.all(
    slot.members.map(async ({ key, member }): Promise<SlotMemberView> => {
      const cacheKey = JSON.stringify([slot.slot, key ?? null, member])
      let shown = asked.get(cacheKey)
      if (shown === undefined) {
        shown = textOf(slot.slot, key, member, declaration, source)
        asked.set(cacheKey, shown)
      }
      return { ...(key === undefined ? {} : { key }), member, shown: await shown }
    }),
  )
  return { slot: slot.slot, members }
}

type Declaration = SlotSource['declarations'][number]

async function textOf(
  slot: string,
  key: string | undefined,
  member: RecordedSlotMember,
  declaration: Declaration | undefined,
  source: SlotSource | undefined,
): Promise<SlotMemberText> {
  const render = (content: ContentPart): string =>
    slotMemberText({ ...(key === undefined ? {} : { key }), content }, declaration?.memberRenderer)

  if (member.kind === 'value') {
    return {
      status: 'recorded',
      content: summarizeContent(member.value),
      text: render(member.value),
    }
  }

  if (source === undefined) {
    return {
      status: 'unavailable',
      reason: 'the dev tools were started without the agent, so no resolver can read this member',
    }
  }
  if (declaration === undefined) {
    return { status: 'unavailable', reason: `the agent no longer declares a slot named "${slot}"` }
  }
  const resolverId = declaration.resolver
  if (resolverId === undefined) {
    return { status: 'unavailable', reason: `slot "${slot}" declares no resolver` }
  }
  const resolver = source.resolvers?.get(resolverId)
  if (resolver === undefined) {
    return { status: 'unavailable', reason: `the agent has no resolver named "${resolverId}"` }
  }

  let content: ContentPart
  try {
    content = await resolver.resolve(member.ref, member.versionId)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { status: 'unavailable', reason: `the resolver failed: ${message}` }
  }
  const text = render(content)
  if (content.hash === member.contentHash) {
    return { status: 'match', content: summarizeContent(content), text }
  }
  return {
    status: 'drifted',
    content: summarizeContent(content),
    text,
    observedHash: content.hash,
  }
}
