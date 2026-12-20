/**
 * Applies the slot writes a tool's result carries.
 *
 * A tool that changes what the model should see beside the transcript, such
 * as a notes tool that sets the open note, returns its writes on its result.
 * The loop calls {@link applyToolSlotWrites} once the result is on the
 * conversation, so each write is anchored at the result's own node. A fork
 * from before that node does not see the write, the same way it does not see
 * the result.
 *
 * Every write goes down as the model's. The model chose the arguments that
 * led to it, so a slot's `addBy` or `removeBy` decides whether the model may
 * make that change. A handler cannot claim to be the host.
 */

// Each slot write is checked against the state the one before it left, so
// every await below has to sit inside its loop.
/* oxlint-disable eslint/no-await-in-loop */

import {
  ConversationDeletedError,
  type CommandContext,
  type ConversationWriter,
} from '../conversation/index.js'
import type { EventId } from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import { type SlotDeclaration, type SlotOperation } from '../slots/index.js'
import { foldSlotOperation } from '../slots/fold.js'
import type { ToolSlotMember, ToolSlotWrite } from '../tools/index.js'
import {
  CONTEXT_STATE_DENIED,
  CONTEXT_STATE_DENIED_VERSION,
  type AttemptedSlotMember,
  type ContextStateDeniedPayload,
} from './events.js'
import { foldDeclaredSlots } from './hook.js'
import type { ResolverRegistry } from './resolver.js'
import { appendSlotOperation, appendSlotOperationToRun } from './state-writer.js'
import type { RunWriter, StageRefs } from './writer.js'

export interface ToolSlotWriteOptions {
  readonly driver: StorageDriver
  readonly conversation: ConversationWriter
  readonly run: RunWriter
  readonly declarations: readonly SlotDeclaration[]
  readonly resolvers: ResolverRegistry
  /** The turn's context. Each conversation-scope write uses it with the model as initiator. */
  readonly context: CommandContext
  /** The step and the tool call that asked, stamped on each run-scope write. */
  readonly refs: StageRefs
  /**
   * The call's `tool.call.completed` event. A conversation-scope write names
   * it as its cause, because the conversation stream carries no tool call id.
   */
  readonly completedEventId: EventId
}

/**
 * Writes each change in order, each one checked against the state the ones
 * before it left. Answers with the id of every event written, accepted or
 * refused.
 *
 * A refused write is recorded as `context.state.denied` and the rest still
 * go ahead. That covers a write the slot does not allow from the model, a
 * write to a slot the agent does not declare, and a `ref` member whose
 * resolver failed. The tool already ran, so failing the call would tell the model
 * that something which happened did not.
 */
export async function applyToolSlotWrites(
  writes: readonly ToolSlotWrite[],
  options: ToolSlotWriteOptions,
): Promise<readonly EventId[]> {
  const { driver, conversation, run, declarations, resolvers, context, refs } = options
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]))
  const state = await foldDeclaredSlots(driver, conversation, run, declarations)
  const emitted: EventId[] = []

  // A refusal goes where the write would have gone, with the same links back
  // to the call that asked for it.
  const refuse = async (
    write: ToolSlotWrite,
    scope: SlotOperation['scope'],
    reason: string,
  ): Promise<EventId> => {
    const payload = deniedPayload(run, write, scope, conversation.head, reason)
    if (scope === 'conversation') {
      const recorded = await conversation.recordEvent(
        CONTEXT_STATE_DENIED,
        CONTEXT_STATE_DENIED_VERSION,
        payload,
        { ...context, initiator: 'model', causedBy: options.completedEventId },
      )
      return recorded.eventId
    }
    return run.recordEvent(
      CONTEXT_STATE_DENIED,
      CONTEXT_STATE_DENIED_VERSION,
      'model',
      payload,
      refs,
    ).event.id
  }

  // Each write has to see the one before it, so these run one at a time.
  for (const write of writes) {
    const declaration = byName.get(write.slot)
    if (declaration === undefined) {
      // With no declaration there is no scope to file it under, so it goes on
      // the run's own stream, where the call that asked for it also sits.
      emitted.push(await refuse(write, 'run', `no slot named "${write.slot}" is declared`))
      continue
    }
    const operation: SlotOperation = { ...write, scope: declaration.scope, initiator: 'model' }
    const current = state.get(declaration.name)
    if (current === undefined) continue
    let result
    try {
      result =
        declaration.scope === 'conversation'
          ? await appendSlotOperation(
              conversation,
              declaration,
              current,
              operation,
              { ...context, initiator: 'model', causedBy: options.completedEventId },
              resolvers,
            )
          : await appendSlotOperationToRun(
              run,
              declaration,
              current,
              operation,
              'model',
              conversation.head,
              resolvers,
              refs,
            )
    } catch (error) {
      if (error instanceof ConversationDeletedError) throw error
      // A `ref` member whose resolver failed. The tool already ran, so this is
      // a refused write like any other, not a failed run.
      const message = error instanceof Error ? error.message : String(error)
      emitted.push(
        await refuse(write, declaration.scope, `the member could not be read: ${message}`),
      )
      continue
    }
    emitted.push(result.eventId)
    if (result.ok) state.set(declaration.name, foldSlotOperation(current, operation))
  }
  return emitted
}

/** What a refused tool write records: the write as it was asked for, and why. */
function deniedPayload(
  run: RunWriter,
  write: ToolSlotWrite,
  scope: SlotOperation['scope'],
  anchor: ConversationWriter['head'],
  reason: string,
): ContextStateDeniedPayload {
  const base = {
    slot: write.slot,
    scope,
    initiator: 'model' as const,
    ...(anchor === undefined ? {} : { anchor }),
    reason,
  }
  const member = (attempted: ToolSlotMember): AttemptedSlotMember =>
    attempted.kind === 'value'
      ? { kind: 'value', value: run.dropIfSecret(attempted.value) }
      : { kind: 'ref', ref: attempted.ref, versionId: attempted.versionId }
  return write.op === 'state.set'
    ? { ...base, op: 'state.set', member: member(write.member) }
    : write.op === 'state.add'
      ? { ...base, op: 'state.add', key: write.key, member: member(write.member) }
      : write.op === 'state.remove'
        ? { ...base, op: 'state.remove', key: write.key }
        : { ...base, op: 'state.clear' }
}
