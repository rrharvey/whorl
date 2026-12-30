/**
 * Writes a slot operation, either while no run is active — for example, the
 * user directly changes a setting outside of any turn — or during one.
 *
 * The idle case uses `ConversationWriter.recordEvent`, the same
 * general-purpose write method `tool.call.expired` uses for events that
 * don't fit the conversation's normal append/branch/move commands. It
 * doesn't move the conversation's current message, so it doesn't need to
 * check one first.
 *
 * The mid-run case uses `RunWriter.recordEvent` instead, writing to the
 * run's own stream. Both share every step of the logic below but which
 * writer the result lands on — checking the operation, dropping a secret out
 * of a value member, and pinning a `ref` member's resolver output all read
 * the same either way.
 */

import type { CommandContext, ConversationWriter } from '../conversation/index.js'
import type { ContentPart, EventId, Initiator, NodeId } from '../events/index.js'
import {
  type FoldedSlotState,
  type SlotDeclaration,
  type SlotMember,
  type SlotOperation,
} from '../slots/index.js'
import { checkOperation } from '../slots/check.js'
import {
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_APPENDED_VERSION,
  CONTEXT_STATE_DENIED,
  CONTEXT_STATE_DENIED_VERSION,
  type AttemptedSlotMember,
  type ContextStateAppendedPayload,
  type ContextStateDeniedPayload,
  type RecordedSlotMember,
} from './events.js'
import { OUTSIDE_A_TURN, type ResolverRegistry } from './resolver.js'
import type { RunWriter, StageRefs } from './writer.js'

/**
 * `Omit` on its own merges a union's fields before dropping one, which loses
 * the per-variant fields. This applies `Omit` to each variant separately
 * instead, so the union's four shapes stay four shapes.
 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/**
 * The one capability `dropSecretMember` needs: something that can drop a
 * secret out of a piece of content. Both `ConversationWriter` and
 * `RunWriter` have this — `RunWriter`'s is a passthrough to the conversation
 * writer it borrowed — so a narrow interface here is what lets the same
 * function serve the idle write and the mid-run write, which land through
 * two different writers.
 */
interface SecretDropper {
  dropIfSecret(part: ContentPart): ContentPart
}

/**
 * Throws away a `value` member that holds a credential, keeping the size and a
 * keyed hash as proof, before anything here writes it down.
 *
 * A message goes through this on its way to the log without anyone asking. A
 * slot operation does not: it is written with `recordEvent`, which hands the
 * conversation an opaque payload, so the content inside one is invisible to it
 * and has to be offered up deliberately.
 *
 * Done before the operation is checked, so both records get it — an operation
 * that is refused still writes down what was attempted, and a credential in a
 * refused write is on the log just the same.
 *
 * A `ref` member needs nothing here. It holds a pointer and a hash of content
 * that still exists somewhere else, which is a different thing from a hash left
 * behind by content that is gone.
 */
function dropSecretMember(dropper: SecretDropper, operation: SlotOperation): SlotOperation {
  if (operation.op !== 'state.set' && operation.op !== 'state.add') return operation
  const member = operation.member
  if (member.kind !== 'value') return operation
  return {
    ...operation,
    member: { kind: 'value', value: dropper.dropIfSecret(member.value) },
  }
}

/** A member with no pinning done. Used for a denial record. */
function attemptedMember(member: SlotMember): AttemptedSlotMember {
  return member.kind === 'ref'
    ? { kind: 'ref', ref: member.ref, versionId: member.versionId }
    : { kind: 'value', value: member.value }
}

/**
 * Runs the resolver for a `ref` member and records what it produced. A
 * `value` member passes through untouched.
 *
 * Only called for a member `checkOperation` already allowed, so a `ref`
 * member here always has a matching resolver declared.
 */
async function pinMember(
  declaration: SlotDeclaration,
  resolvers: ResolverRegistry,
  member: SlotMember,
): Promise<RecordedSlotMember> {
  if (member.kind === 'value') return { kind: 'value', value: member.value }
  const resolverId = declaration.resolver
  if (resolverId === undefined) {
    throw new TypeError(`slot "${declaration.name}" declares no resolver for its ref members`)
  }
  const resolver = resolvers.get(resolverId)
  if (resolver === undefined) {
    throw new TypeError(`no resolver registered for id "${resolverId}"`)
  }
  const resolved = await resolver.resolve(member.ref, member.versionId, OUTSIDE_A_TURN)
  return { kind: 'ref', ref: member.ref, versionId: member.versionId, contentHash: resolved.hash }
}

function attemptedPayload(
  operation: SlotOperation,
  anchor: ContextStateAppendedPayload['anchor'],
): DistributiveOmit<ContextStateDeniedPayload, 'reason'> {
  const withAnchor = anchor === undefined ? {} : { anchor }
  switch (operation.op) {
    case 'state.set':
      return {
        op: 'state.set',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        member: attemptedMember(operation.member),
        ...withAnchor,
      }
    case 'state.clear':
      return {
        op: 'state.clear',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        ...withAnchor,
      }
    case 'state.add':
      return {
        op: 'state.add',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        key: operation.key,
        member: attemptedMember(operation.member),
        ...withAnchor,
      }
    case 'state.remove':
      return {
        op: 'state.remove',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        key: operation.key,
        ...withAnchor,
      }
    default: {
      const exhaustive: never = operation
      throw new TypeError(`unknown slot operation: ${JSON.stringify(exhaustive)}`)
    }
  }
}

async function pinnedPayload(
  declaration: SlotDeclaration,
  resolvers: ResolverRegistry,
  operation: SlotOperation,
  anchor: ContextStateAppendedPayload['anchor'],
): Promise<ContextStateAppendedPayload> {
  const withAnchor = anchor === undefined ? {} : { anchor }
  switch (operation.op) {
    case 'state.set':
      return {
        op: 'state.set',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        member: await pinMember(declaration, resolvers, operation.member),
        ...withAnchor,
      }
    case 'state.clear':
      return {
        op: 'state.clear',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        ...withAnchor,
      }
    case 'state.add':
      return {
        op: 'state.add',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        key: operation.key,
        member: await pinMember(declaration, resolvers, operation.member),
        ...withAnchor,
      }
    case 'state.remove':
      return {
        op: 'state.remove',
        slot: operation.slot,
        scope: operation.scope,
        initiator: operation.initiator,
        key: operation.key,
        ...withAnchor,
      }
    default: {
      const exhaustive: never = operation
      throw new TypeError(`unknown slot operation: ${JSON.stringify(exhaustive)}`)
    }
  }
}

/**
 * Whether a slot operation was applied, and where its event landed in the log.
 * A rejected operation is written too, with the reason.
 *
 * @stable
 */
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
 * A denied operation is never resolved — we check first, so a refused
 * write never calls a resolver.
 *
 * The caller has to build `state` first — usually by calling
 * `foldConversationSlotState` in `state-reader.ts` — since this function
 * only checks and writes, it doesn't read anything back.
 *
 * @stable
 */
export async function appendSlotOperation(
  conversation: ConversationWriter,
  declaration: SlotDeclaration,
  state: FoldedSlotState,
  attempted: SlotOperation,
  context: CommandContext,
  resolvers: ResolverRegistry,
): Promise<AppendSlotOperationResult> {
  const anchor = conversation.head
  // The check reads which kind of member this is and nothing inside it, so
  // dropping first cannot change the answer.
  const operation = dropSecretMember(conversation, attempted)
  const check = checkOperation(declaration, state, operation)
  if (!check.allowed) {
    const payload: ContextStateDeniedPayload = {
      ...attemptedPayload(operation, anchor),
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
  const payload = await pinnedPayload(declaration, resolvers, operation, anchor)
  const recorded = await conversation.recordEvent(
    CONTEXT_STATE_APPENDED,
    CONTEXT_STATE_APPENDED_VERSION,
    payload,
    context,
  )
  return { ok: true, ...recorded }
}

/**
 * The same check-then-write as {@link appendSlotOperation}, for a slot
 * operation that happens mid-run rather than while idle. Writes to `run`'s
 * own stream through `RunWriter.recordEvent`, instead of the conversation's.
 *
 * `anchor` is taken as a parameter rather than read off `run`, unlike
 * `appendSlotOperation` reading `conversation.head` itself — `RunWriter`
 * does not own conversation state the way `ConversationWriter` does, so the
 * caller (which does have the conversation in hand) supplies the head it
 * observed.
 *
 * `initiator` is a parameter rather than pulled from `attempted.initiator`,
 * because it names who the *event* is attributed to — the loop stages
 * everything a hook proposes as `system`, whatever the operation itself
 * says about who may add or remove.
 *
 * `refs` ties the event to the step and the tool call that asked for it, when
 * a tool did. A hook's write leaves them out.
 *
 * @internal
 */
export async function appendSlotOperationToRun(
  run: RunWriter,
  declaration: SlotDeclaration,
  state: FoldedSlotState,
  attempted: SlotOperation,
  initiator: Initiator,
  anchor: NodeId | undefined,
  resolvers: ResolverRegistry,
  refs: StageRefs = {},
): Promise<AppendSlotOperationResult> {
  // The check reads which kind of member this is and nothing inside it, so
  // dropping first cannot change the answer.
  const operation = dropSecretMember(run, attempted)
  const check = checkOperation(declaration, state, operation)
  if (!check.allowed) {
    const payload: ContextStateDeniedPayload = {
      ...attemptedPayload(operation, anchor),
      reason: check.reason,
    }
    const staged = run.recordEvent(
      CONTEXT_STATE_DENIED,
      CONTEXT_STATE_DENIED_VERSION,
      initiator,
      payload,
      refs,
    )
    return { ok: false, reason: check.reason, seq: staged.seq, eventId: staged.event.id }
  }
  const payload = await pinnedPayload(declaration, resolvers, operation, anchor)
  const staged = run.recordEvent(
    CONTEXT_STATE_APPENDED,
    CONTEXT_STATE_APPENDED_VERSION,
    initiator,
    payload,
    refs,
  )
  return { ok: true, seq: staged.seq, eventId: staged.event.id }
}
