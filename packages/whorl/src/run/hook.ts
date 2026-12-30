/**
 * The pre-assembly hook: a first-class, explicitly-impure extension point
 * that runs before assembly, once per step.
 *
 * A hook may read anything impure — the network, the clock, a live index —
 * but it may only affect context by emitting recorded operations onto the
 * path: slot operations with pins and hashes, or message appends. It never
 * gets a handle on the assembled payload. `ProposalHookContext` is that
 * seam: `propose` and `appendMessage` are the only two ways a hook changes
 * what the model sees. `progress` reaches the user's page and nothing else.
 *
 * The emitter (`createProposalEmitter`) is what makes `propose` safe to call
 * more than once against the same slot within one hook, or across several
 * hooks in the same step, with no disk round trip between calls. It seeds a
 * local, per-step `FoldedSlotState` for every declared slot once, from
 * whatever is on disk (and, for a run-scope slot, whatever the run has
 * staged but not flushed — see `RunWriter.ownEvents`), then keeps that state
 * current in memory with the slots package's pure `foldSlotOperation` after
 * every accepted write. `checkOperation` — reached through
 * `appendSlotOperation`/`appendSlotOperationToRun` — always sees the effect
 * of every call before it, in this same step, with nothing re-read.
 */

import type {
  ApplyResult,
  CommandContext,
  ConversationWriter,
  MessageDraft,
  MessageNode,
} from '../conversation/index.js'
import type { EventId, JsonValue, RunId } from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { type FoldedSlotState, type SlotDeclaration, type SlotOperation } from '../slots/index.js'
import { emptySlotState, foldSlotOperation } from '../slots/fold.js'
import type { CompactionOutcome, CompactionRangeRequest } from './compaction.js'
import { readStream } from './read.js'
import type { ResolverRegistry } from './resolver.js'
import {
  appendSlotOperation,
  appendSlotOperationToRun,
  type AppendSlotOperationResult,
} from './state-writer.js'
import { foldConversationSlotState, foldRunSlotState, mergeRunEvents } from './state-reader.js'
import type { RunWriter } from './writer.js'

/**
 * Everything a hook invocation sees and can do. Read-only beyond its
 * methods — there is deliberately no way to reach the blocks assembly is
 * about to build, only to leave something on the path for the *next* assembly
 * to find.
 *
 * @stable
 */
export interface ProposalHookContext<HostContext = unknown> {
  /**
   * The tenant and conversation the run belongs to. A host's hooks are shared
   * by every turn it runs, for every tenant, so this is how a hook knows whose
   * data to read.
   */
  readonly scope: ConversationScope
  /** The run this step belongs to. A resumed run keeps the id it started with. */
  readonly runId: RunId
  /** 0-based, the same step index the assembly this hook precedes will carry. */
  readonly stepIndex: number
  /** The clock value this step is using. A hook that needs "now" reads this, not the wall clock. */
  readonly assembledAt: number
  /** Root to head, oldest first, as of the moment this hook started. */
  readonly path: readonly MessageNode[]
  /**
   * The value the host passed for this turn as `hostContext`. `undefined`
   * when the host passed none. Whorl never writes it to the log.
   */
  readonly host: HostContext
  /**
   * Tells the clients on this conversation what the hook is doing, such as
   * `progress({ label: 'Loading your notes' })`. Works as `progress` on a tool's
   * context does, and does nothing once the hook has ended.
   */
  readonly progress: (data: JsonValue) => void
  /** Writes one slot operation, checked and recorded the same way a direct write is. */
  propose(operation: SlotOperation): Promise<AppendSlotOperationResult>
  /** Appends a message under the current head — a hook's own escape hatch beyond a slot write. */
  appendMessage(draft: MessageDraft): Promise<ApplyResult>
  /**
   * Triggers compaction of a range: a real sub-run that summarizes it, with
   * `context.compacted` recorded on the parent's stream when it succeeds.
   * Absent on the context `createProposalEmitter` builds in isolation (e.g.
   * in tests) — the loop is what constructs this, from whatever's already
   * open, and attaches it before a hook actually runs. See `compactRange`.
   */
  readonly compact?: (request: CompactionRangeRequest) => Promise<CompactionOutcome>
}

/**
 * A hook: host code that runs before each step and may propose changes to slots.
 *
 * @stable
 */
export interface ProposalHook {
  /** Stable across versions. Identifies this hook on `context.assembled.proposalHookVersions`. */
  readonly id: string
  /** Lands beside `id` on `proposalHookVersions`. Bump for any change to what this hook does. */
  readonly version: string
  /**
   * When `true`, a throw from `run` is recorded as a `proposal-hook-skipped`
   * deviation instead of failing the step. Absent (or `false`) means a throw
   * fails the step, the same as a throw from `AssemblyPolicy.decide`.
   */
  readonly bestEffort?: boolean
  run(ctx: ProposalHookContext): Promise<void>
}

/**
 * The hooks an agent runs, in order.
 *
 * @stable
 */
export interface ProposalHookRegistry {
  readonly hooks: readonly ProposalHook[]
}

/**
 * Builds a registry. Throws if two hooks share an id.
 *
 * @advanced
 */
export function proposalHookRegistry(hooks: readonly ProposalHook[]): ProposalHookRegistry {
  const seen = new Set<string>()
  for (const hook of hooks) {
    if (seen.has(hook.id)) {
      throw new TypeError(`two proposal hooks are declared with the same id: ${hook.id}`)
    }
    seen.add(hook.id)
  }
  return { hooks }
}

/**
 * For a run that declares no pre-assembly hooks.
 *
 * @internal
 */
export const NO_HOOKS: ProposalHookRegistry = proposalHookRegistry([])

/**
 * One hook's turn at the emitter: its context, and what it emitted through that context.
 *
 * @internal
 */
export interface ProposalHookInvocation {
  /** The loop adds `progress` and `compact`, which need the run around the hook. */
  readonly context: Omit<ProposalHookContext, 'progress' | 'compact'>
  /**
   * Filled in as `context.propose`/`context.appendMessage` succeed or are
   * denied — a denial is included, since `context.state.denied` is exactly
   * what a reader wants traceable back to the hook that tried it. Read this
   * after `hook.run(context)` resolves; it keeps growing until then.
   */
  readonly emittedEventIds: readonly EventId[]
}

/**
 * Gives each hook its context for one step, and writes the slot changes it proposes.
 *
 * @internal
 */
export interface ProposalEmitter {
  /** Builds the context for one hook's turn, sharing this step's local slot-state cache. */
  invocation(
    stepIndex: number,
    assembledAt: number,
    path: readonly MessageNode[],
  ): ProposalHookInvocation
}

/**
 * What the hook runner needs: the driver, the writers, the slot declarations and the resolvers.
 *
 * @internal
 */
export interface ProposalEmitterOptions {
  readonly driver: StorageDriver
  readonly conversation: ConversationWriter
  readonly run: RunWriter
  readonly declarations: readonly SlotDeclaration[]
  readonly resolvers: ResolverRegistry
  /** The turn's context, reused for every conversation-scope write a hook makes, with `initiator` forced to `system`. */
  readonly context: CommandContext
  /** The host's value for this turn, handed to every hook as `host`. */
  readonly host?: unknown
}

/**
 * Every declared slot's state at the conversation's head, keyed by slot name.
 *
 * Reads each stream once, whatever the number of slots. A run-scope slot
 * folds over the run's stream plus the events this run has staged and not yet
 * flushed, so a write made earlier in the same run counts. Shared by hooks and
 * by tools that write slots, so both start from the same state.
 */
export async function foldDeclaredSlots(
  driver: StorageDriver,
  conversation: ConversationWriter,
  run: RunWriter,
  declarations: readonly SlotDeclaration[],
): Promise<Map<string, FoldedSlotState>> {
  const conversationEvents = await readStream(driver, conversation.stream)
  const needsRunEvents = declarations.some((declaration) => declaration.scope !== 'conversation')
  const runEvents = needsRunEvents
    ? mergeRunEvents(await readStream(driver, run.stream), run.ownEvents)
    : []
  return new Map<string, FoldedSlotState>(
    declarations.map((declaration) => [
      declaration.name,
      declaration.scope === 'conversation'
        ? foldConversationSlotState(
            conversation.tree,
            conversation.head,
            declaration,
            conversationEvents,
          )
        : foldRunSlotState(conversation.tree, conversation.head, declaration, runEvents),
    ]),
  )
}

/**
 * Seeds one step's local slot-state cache and returns something that can
 * build a `ProposalHookContext` for each hook in turn, all of them sharing
 * that cache.
 *
 * One driver read per stream, up front, no matter how many hooks or how many
 * `propose` calls follow — that is the whole point of seeding once instead
 * of re-folding on every call.
 *
 * @internal
 */
export async function createProposalEmitter(
  options: ProposalEmitterOptions,
): Promise<ProposalEmitter> {
  const { driver, conversation, run, declarations, resolvers, context, host } = options
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]))

  const state = await foldDeclaredSlots(driver, conversation, run, declarations)

  function invocation(
    stepIndex: number,
    assembledAt: number,
    path: readonly MessageNode[],
  ): ProposalHookInvocation {
    const emitted: EventId[] = []

    async function propose(operation: SlotOperation): Promise<AppendSlotOperationResult> {
      const declaration = byName.get(operation.slot)
      if (declaration === undefined) {
        throw new TypeError(`no slot named "${operation.slot}" is declared`)
      }
      const current = state.get(declaration.name) ?? emptySlotState(declaration.shape)
      const result =
        declaration.scope === 'conversation'
          ? await appendSlotOperation(
              conversation,
              declaration,
              current,
              operation,
              { ...context, initiator: 'system' },
              resolvers,
            )
          : await appendSlotOperationToRun(
              run,
              declaration,
              current,
              operation,
              'system',
              conversation.head,
              resolvers,
            )
      emitted.push(result.eventId)
      // A denied operation changed nothing — the pure fold is only correct to
      // apply on top of what was actually accepted.
      if (result.ok) state.set(declaration.name, foldSlotOperation(current, operation))
      return result
    }

    async function appendMessage(draft: MessageDraft): Promise<ApplyResult> {
      const result = await run.appendMessage(draft, conversation.head)
      if (result.ok) emitted.push(result.eventId)
      return result
    }

    // Copied, so a hook holds plain values. It never holds the writer's own scope object.
    const { tenantId, conversationId } = conversation.scope
    return {
      context: {
        scope: { tenantId, conversationId },
        runId: run.runId,
        stepIndex,
        assembledAt,
        path,
        host,
        propose,
        appendMessage,
      },
      emittedEventIds: emitted,
    }
  }

  return { invocation }
}
