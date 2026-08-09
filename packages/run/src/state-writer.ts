/**
 * Writes a slot operation for the case where no run is active — for
 * example, the user directly changes a setting outside of any turn.
 *
 * This uses `ConversationWriter.recordEvent`, the same general-purpose
 * write method `tool.call.expired` uses for events that don't fit the
 * conversation's normal append/branch/move commands. It doesn't move the
 * conversation's current message, so it doesn't need to check one first.
 *
 * A slot operation that happens *during* a run needs to be written to that
 * run's own stream instead, which is separate code that doesn't exist yet.
 */

import type { CommandContext, ConversationWriter } from '@rharvey/whorl-conversation'
import type { EventId } from '@rharvey/whorl-events'
import {
  checkOperation,
  type FoldedSlotState,
  type SlotDeclaration,
  type SlotOperation,
} from '@rharvey/whorl-slots'
import {
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_APPENDED_VERSION,
  CONTEXT_STATE_DENIED,
  CONTEXT_STATE_DENIED_VERSION,
  type ContextStateAppendedPayload,
  type ContextStateDeniedPayload,
} from './events.js'

function recordedOperation(
  operation: SlotOperation,
  anchor: ContextStateAppendedPayload['anchor'],
): ContextStateAppendedPayload {
  const withAnchor = anchor === undefined ? {} : { anchor }
  switch (operation.op) {
    case 'state.set':
      return {
        op: 'state.set',
        slot: operation.slot,
        scope: operation.scope,
        member: operation.member,
        ...withAnchor,
      }
    case 'state.clear':
      return { op: 'state.clear', slot: operation.slot, scope: operation.scope, ...withAnchor }
    case 'state.add':
      return {
        op: 'state.add',
        slot: operation.slot,
        scope: operation.scope,
        key: operation.key,
        member: operation.member,
        ...withAnchor,
      }
    case 'state.remove':
      return {
        op: 'state.remove',
        slot: operation.slot,
        scope: operation.scope,
        key: operation.key,
        ...withAnchor,
      }
    default: {
      const exhaustive: never = operation
      throw new TypeError(`unknown slot operation: ${JSON.stringify(exhaustive)}`)
    }
  }
}

export type AppendSlotOperationResult =
  | { readonly ok: true; readonly seq: number; readonly eventId: EventId }
  | { readonly ok: false; readonly reason: string; readonly seq: number; readonly eventId: EventId }

/**
 * Checks one operation against the slot's declaration and its current
 * state, then writes the result either way: a `context.state.appended`
 * event if it's allowed, or a `context.state.denied` event with the reason
 * if it's not. A denial is not an error — it's a permanent record that the
 * operation was tried and refused.
 *
 * The caller has to build `state` first — usually by calling
 * `foldConversationSlotState` in `state-reader.ts` — since this function
 * only checks and writes, it doesn't read anything back.
 */
export async function appendSlotOperation(
  conversation: ConversationWriter,
  declaration: SlotDeclaration,
  state: FoldedSlotState,
  operation: SlotOperation,
  context: CommandContext,
): Promise<AppendSlotOperationResult> {
  const anchor = conversation.head
  const check = checkOperation(declaration, state, operation)
  if (!check.allowed) {
    const payload: ContextStateDeniedPayload = {
      ...recordedOperation(operation, anchor),
      reason: check.reason,
    }
    const recorded = await conversation.recordEvent(
      CONTEXT_STATE_DENIED,
      CONTEXT_STATE_DENIED_VERSION,
      payload,
      context,
    )
    return { ok: false, reason: check.reason, ...recorded }
  }
  const payload = recordedOperation(operation, anchor)
  const recorded = await conversation.recordEvent(
    CONTEXT_STATE_APPENDED,
    CONTEXT_STATE_APPENDED_VERSION,
    payload,
    context,
  )
  return { ok: true, ...recorded }
}
