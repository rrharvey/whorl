/**
 * Where a recorded run started, and what its prompt held there.
 *
 * A replay and a capture both need the same three facts off a recorded run's
 * own stream, so they are worked out once here rather than twice: which node
 * the run assembled its first step against, what its slot block held at that
 * point, and whether that block changed while the run was going.
 *
 * Nothing here throws. Each caller says its own refusal in its own words — a
 * replay that cannot rebuild a prompt and a capture that cannot copy one are
 * different refusals to a reader, even where they come from the same fact.
 */

import type { DurableEvent, NodeId } from '@rrharvey/whorl-events'
import type { StorageDriver } from '@rrharvey/whorl-log'
import {
  CONTEXT_ASSEMBLED,
  hasValue,
  isStated,
  readStream,
  type ContextAssembledPayload,
} from '@rrharvey/whorl-run'
import type { RunAddress } from './replay.js'

/** Every step's recipe, in the order the run wrote them. */
export async function readRecipes(
  driver: StorageDriver,
  source: RunAddress,
): Promise<readonly ContextAssembledPayload[]> {
  const events = await readStream(driver, {
    scope: 'run',
    tenantId: source.scope.tenantId,
    conversationId: source.scope.conversationId,
    runId: source.runId,
  })
  return recipesIn(events)
}

/** The same, from a run stream somebody already read. */
export function recipesIn(events: readonly DurableEvent[]): readonly ContextAssembledPayload[] {
  return (
    events
      .filter((event) => event.type === CONTEXT_ASSEMBLED)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      .map((event) => event.payload as ContextAssembledPayload)
  )
}

/**
 * The node the run assembled its first step against.
 *
 * This is the entry point, and it is not the message that triggered the run.
 * The two differ whenever a pre-assembly hook appended something, and in that
 * case the hook's message is part of the starting transcript.
 */
export function entryNodeOf(recipes: readonly ContextAssembledPayload[]): NodeId | undefined {
  return recipes[0]?.headNodeId
}

/**
 * Whether this step's prompt had anything in its slot block.
 *
 * A run that declared a slot and never put anything in it is fine to replay
 * from the message path alone: the prompt it sent is one that can be rebuilt
 * exactly. So the test is on the members, not on the declarations.
 *
 * The field is restated, so a step can point back at an earlier one instead of
 * stating its own value. That step's record is checked here too, which is why
 * callers look at every step rather than only the first. A statement held in a
 * blob is not an empty slot — nothing that small is written out of the event —
 * so it counts without the blob being read.
 */
export function heldSlotContent(recipe: ContextAssembledPayload): boolean {
  const { slots } = recipe
  if (slots === undefined) return false
  if (hasValue(slots)) return slots.value.some((slot) => slot.members.length > 0)
  return isStated(slots)
}

/**
 * Whether the slot block changed between the run's first step and any later
 * one.
 *
 * A case carries the state the prompt held at the entry point and can carry
 * nothing else — a hook that writes a slot mid-run writes to a stream the case
 * does not hold, and a concurrent host write lands there too. So a run whose
 * block moved is one a case cannot reproduce past the step it moved at.
 *
 * Comparing hashes is enough and needs no blob fetch: every restated field
 * carries its own hash, and a step pointing back at an earlier statement
 * carries the same hash that statement did.
 */
export function slotsChangedMidRun(recipes: readonly ContextAssembledPayload[]): boolean {
  const first = recipes[0]
  if (first === undefined) return false
  return recipes.some((recipe) => recipe.slots?.hash !== first.slots?.hash)
}
