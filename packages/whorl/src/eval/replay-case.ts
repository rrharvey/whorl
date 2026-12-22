/**
 * Replaying a case: a run rebuilt from a dataset's own copies, not from the
 * log it came out of.
 *
 * This is the same run a bare replay produces — same `runTurn`, same events,
 * same barriers — with one thing added. A case carries the slot members its
 * recorded prompt held, so those are written into the eval conversation before
 * the turn opens, and the prompt the model sees has them in it. That is the
 * whole reason `replayRun` refuses a run whose prompt held slot content and this
 * does not: there is somewhere for the members to come from now.
 *
 * **The members are seeded as ordinary slot operations on the eval
 * conversation's own stream**, one per member, written straight to the log
 * rather than through the writer that stages a slot write. Going through that
 * writer would re-run the resolver and pin whatever it says today, which would
 * hide the very drift a pin exists to expose.
 *
 * Each seeded operation is unanchored, meaning it applies from the very start
 * of the conversation. That is also the only thing that could work: the copied
 * transcript gets fresh node ids, so an anchor from the recording would name a
 * node this tree does not have.
 *
 * **Seeded slots are conversation-scope, and a declaration that says otherwise
 * is refused.** A run- or local-scope slot folds from the run's own stream, and
 * that stream does not exist until the turn opens it — opening it early to
 * write into it would take over from the writer and put `run.started` somewhere other
 * than the first event. Nothing inside the run can tell the difference: the
 * recipe records no scope, so the prompt and the recipe come out the same
 * either way.
 *
 * **The declarations come from the caller, not from the case.** They are
 * configuration under test — what `maxMembers` is, which renderer runs, who may
 * write — and configuration is what a variant varies. The case says what was in
 * the slot; the request says what the slot is.
 */

import {
  openConversation,
  type CommandContext,
  type ConversationWriter,
  type SecretHashKey,
} from '../conversation/index.js'
import type { NodeId, RunId } from '../events/index.js'
import type { ConversationScope, LogNotifier, StorageDriver } from '../log/index.js'
import {
  CONTEXT_STATE_APPENDED,
  CONTEXT_STATE_APPENDED_VERSION,
  runTurn,
  type AssemblyConfig,
  type AssemblyPolicy,
  type ContextStateAppendedPayload,
  type EvalProvenance,
  type ModelAdapter,
  type RenderedSlot,
  type Renderer,
  type ResolverRegistry,
  type ModelSettings,
  type StepSettingsFunction,
  type Guardrail,
  type TransientSink,
  type TurnResult,
} from '../run/index.js'
import type { SlotDeclaration } from '../slots/index.js'
import type { ToolEvalSpec, ToolRegistry } from '../tools/index.js'
import type { CaseId, EvalCase } from './case.js'
import type { DatasetStore } from './dataset-store.js'
import { createReplayFulfiller } from './fulfiller.js'
import type { FixtureSet } from './fixtures.js'
import { copyPath, ReplayError, specsFor, type RunAddress } from './replay.js'

/**
 * What replaying a case needs: the case, where the new run goes, and the
 * configuration under test.
 *
 * @stable
 */
export interface ReplayCaseRequest {
  readonly driver: StorageDriver
  readonly store: DatasetStore
  readonly caseId: CaseId
  /** Where the replayed run goes: a conversation of its own, in the case's tenant. */
  readonly into: ConversationScope
  readonly secretHashKey: SecretHashKey
  /** Who the replay runs as, and under which trace. `causedBy` is set by the driver. */
  readonly context: Omit<CommandContext, 'causedBy'>

  // ── The configuration under test ──────────────────────────────────────────

  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly modelSettings: ModelSettings
  /**
   * Picks the model, its settings and the tool choice per step, the same way
   * it does on a live turn. A replay of a fixed-shape turn passes the function
   * the recording ran with, or a different one to test a different shape.
   */
  readonly stepSettings?: StepSettingsFunction
  /**
   * The host's guardrails, which run on every replayed step the way they ran
   * live, in the same order. They are host code that reads only what it is
   * handed, so a replay checks the new model text with the same rules, and its
   * `guardrail.evaluated` events say what this run's checks decided.
   */
  readonly guardrails?: readonly Guardrail[]
  /** @deprecated Use `guardrails`. A single check is read as a list of one. */
  readonly guardrail?: Guardrail
  readonly assembly: AssemblyConfig
  readonly policy?: AssemblyPolicy
  /**
   * The slots this run declares, and the resolvers their `ref` members need.
   *
   * Every declaration the case holds members for has to be here and has to be
   * conversation-scope, or the run gets a prompt short by whatever is missing.
   */
  readonly slots?: {
    readonly declarations: readonly SlotDeclaration[]
    readonly resolvers?: ResolverRegistry
  }
  readonly tools?: ToolRegistry
  readonly specs?: ReadonlyMap<string, ToolEvalSpec>
  /** The experiment, variant, or trial this replay belongs to. The case is named by the driver. */
  readonly eval?: {
    readonly experimentRef?: string
    readonly variantId?: string
    readonly trialIndex?: number
  }

  readonly runId?: RunId
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly blobStatementsOver?: number
  readonly sink?: TransientSink
  readonly notifier?: LogNotifier
  readonly signal?: AbortSignal
}

/**
 * What replaying a case produced: the turn's result, where the new run is, and
 * the case it came from.
 *
 * @stable
 */
export interface ReplayCaseResult {
  /** What the turn did, exactly as a live turn reports it. */
  readonly result: TurnResult
  readonly replay: RunAddress
  readonly case: EvalCase
  /** The leaf of the copied transcript, and the head the run assembled against. */
  readonly entryNodeId: NodeId
  readonly seededMessages: number
  /** How many slot members were written into the eval conversation before the turn. */
  readonly seededSlotMembers: number
  readonly fixtures: FixtureSet
}

/**
 * Replays one case and returns the run it produced.
 *
 * The eval conversation is left behind holding the copied transcript, the
 * seeded slot state, and everything the replay appended. The case is the
 * durable copy, so that conversation is derived state: mark it deleted once the
 * scores are durable, and run the case again when a new starting point is
 * wanted.
 *
 * @stable
 */
export async function replayCase(request: ReplayCaseRequest): Promise<ReplayCaseResult> {
  const { driver, into } = request

  const found = await request.store.case(request.caseId)
  if (found === undefined) {
    throw new ReplayError('unknown-case', `no case ${request.caseId} to replay`)
  }
  if (found.tombstone !== undefined) {
    throw new ReplayError(
      'case-tombstoned',
      `case ${request.caseId} had its copies destroyed on ${found.tombstone.tombstonedAt}, so` +
        ` there is nothing left to run`,
    )
  }
  const content = found.content
  if (content === undefined) {
    throw new ReplayError(
      'case-has-no-content',
      `case ${request.caseId} holds no copies, so there is nothing to run`,
    )
  }
  if (into.tenantId !== found.tenantId) {
    throw new ReplayError(
      'cross-tenant-replay',
      `a replay stays in the case's tenant, and ${into.tenantId} is not ${found.tenantId}`,
    )
  }
  if (into.conversationId === found.provenance.sourceConversationId) {
    throw new ReplayError(
      'replay-into-source',
      `a replay may not write into the conversation its case was copied from, and` +
        ` ${into.conversationId} is that conversation`,
    )
  }

  if (content.slotsChangedMidRun) {
    throw new ReplayError(
      'slots-changed-mid-run',
      `the run case ${request.caseId} was cut from wrote its slot block again after its first` +
        ` step, and a case carries only what the prompt held at the entry point — so past that` +
        ` step this replay's prompt would differ from the recording with nothing saying so`,
    )
  }

  const declarations = request.slots?.declarations ?? []
  checkSeedable(content.slots, declarations)

  // Blobs first, events second, the same order the driver asks for everywhere:
  // a part copied into this conversation must resolve the moment it lands, and
  // the address is the content hash, so putting the bytes under it is all that
  // takes.
  for (const blob of content.blobs) {
    // oxlint-disable-next-line eslint/no-await-in-loop
    await driver.putBlob(into, blob)
  }

  const fixtures: FixtureSet = {
    sourceRunId: found.provenance.sourceRunId,
    // The blobs are here now, so a fixture whose result lived in one resolves
    // against this conversation rather than the source's — which may be gone.
    scope: into,
    fixtures: content.fixtures,
  }

  const conversation = await openConversation(driver, into, {
    secretHashKey: request.secretHashKey,
    principal: request.context.principal,
    ...(request.now === undefined ? {} : { now: request.now }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })

  try {
    const seededSlotMembers = await seedSlots(conversation, content.slots, request.context)
    const causedBy = await copyPath(conversation, content.transcript, request.context)
    const entryNodeId = conversation.head
    if (entryNodeId === undefined) {
      throw new ReplayError(
        'empty-case-transcript',
        `case ${request.caseId} carries no transcript, so there is no head to assemble against`,
      )
    }

    const result = await runTurn({
      driver,
      conversation,
      context: { ...request.context, ...(causedBy === undefined ? {} : { causedBy }) },
      renderer: request.renderer,
      adapter: request.adapter,
      model: request.model,
      modelSettings: request.modelSettings,
      ...(request.stepSettings === undefined ? {} : { stepSettings: request.stepSettings }),
      ...(request.guardrails === undefined ? {} : { guardrails: request.guardrails }),
      ...(request.guardrail === undefined ? {} : { guardrail: request.guardrail }),
      assembly: {
        ...request.assembly,
        tools: request.assembly.tools ?? request.tools?.declarations ?? [],
      },
      fulfiller: createReplayFulfiller({
        driver,
        fixtures,
        specs: specsFor(request.tools, request.specs),
      }),
      eval: provenanceOf(found, request.eval),
      ...(request.slots === undefined ? {} : { slots: request.slots }),
      ...(request.policy === undefined ? {} : { policy: request.policy }),
      ...(request.runId === undefined ? {} : { runId: request.runId }),
      ...(request.now === undefined ? {} : { now: request.now }),
      ...(request.blobStatementsOver === undefined
        ? {}
        : { blobStatementsOver: request.blobStatementsOver }),
      ...(request.sink === undefined ? {} : { sink: request.sink }),
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })

    return {
      result,
      replay: { scope: into, runId: result.runId },
      case: found,
      entryNodeId,
      seededMessages: content.transcript.length,
      seededSlotMembers,
      fixtures,
    }
  } finally {
    await conversation.close()
  }
}

/**
 * What this run is an eval of.
 *
 * It always names the case, because the case is what was run. It also names the
 * recorded run and the conversation that held it, so a reader holding only
 * `run.started` can find the recording without going through the dataset —
 * which is what a divergence comparison needs, since that takes both addresses
 * from its caller. The recording may since have been destroyed; the ids are
 * still what this was a case of, and a reader that cannot find the stream has
 * learnt something true.
 */
function provenanceOf(found: EvalCase, fields: ReplayCaseRequest['eval']): EvalProvenance {
  return {
    ...fields,
    sourceCaseRef: found.caseId,
    sourceRunId: found.provenance.sourceRunId,
    sourceConversationId: found.provenance.sourceConversationId,
  }
}

/**
 * Refuses a run whose declarations cannot hold what the case carries.
 *
 * Three ways that happens. A slot the case has members for that this run does
 * not declare would drop them silently, which is the short prompt the whole slot
 * refusal exists to prevent. A slot declared `run` or `local` scope folds from
 * the run's own stream, which does not exist yet at seeding time. And a slot
 * declared the other shape from the one the recording had drops every member
 * just as quietly: a keyed member is written as `state.add`, which a register
 * ignores, and a keyless one as `state.set`, which a set ignores.
 *
 * Exported because the answer depends on the case and the declarations
 * together, so a caller running many cases under one set of declarations can ask
 * before it starts spending rather than finding out part way through.
 *
 * @internal
 */
export function checkSeedable(
  slots: readonly RenderedSlot[],
  declarations: readonly SlotDeclaration[],
): void {
  const byName = new Map(declarations.map((one) => [one.name, one]))
  for (const slot of slots) {
    if (slot.members.length === 0) continue
    const declaration = byName.get(slot.slot)
    if (declaration === undefined) {
      throw new ReplayError(
        'slot-not-declared',
        `the case holds ${slot.members.length} member(s) for slot "${slot.slot}", and this run` +
          ` declares no such slot, so the prompt would be short by whatever it held`,
      )
    }
    if (declaration.scope !== 'conversation') {
      throw new ReplayError(
        'slot-scope-not-seedable',
        `slot "${slot.slot}" is declared ${declaration.scope}-scope, so its members are read from` +
          ` the run's own stream — and that stream does not exist until the turn opens it, so` +
          ` there is nowhere to put what the case holds`,
      )
    }
    // A member with a key came out of a set and one without came out of a
    // register, so the keys are what says which shape the recording's slot had.
    const keyed = declaration.shape === 'set'
    const wrong = slot.members.filter((one) => (one.key !== undefined) !== keyed)
    if (wrong.length > 0) {
      throw new ReplayError(
        'slot-shape-not-seedable',
        `slot "${slot.slot}" is declared ${declaration.shape}-shaped, and ${wrong.length} of the` +
          ` member(s) the case holds for it came out of the other shape — seeding those would` +
          ` write operations this slot ignores, leaving the prompt short by every one of them`,
      )
    }
  }
}

/**
 * Writes the case's slot members onto the eval conversation's stream.
 *
 * One `state.add` per keyed member and one `state.set` for a keyless one, in the
 * order the recording rendered them, each member written exactly as it was
 * pinned. A `ref` member stays a ref: converting one to a value would empty the
 * resolver versions the recipe records, and a recipe check would then read every
 * case-driven replay as misconfigured against its source.
 */
async function seedSlots(
  conversation: ConversationWriter,
  slots: readonly RenderedSlot[],
  context: Omit<CommandContext, 'causedBy'>,
): Promise<number> {
  let written = 0
  for (const slot of slots) {
    for (const rendered of slot.members) {
      const payload: ContextStateAppendedPayload =
        rendered.key === undefined
          ? {
              op: 'state.set',
              slot: slot.slot,
              scope: 'conversation',
              initiator: 'system',
              member: rendered.member,
            }
          : {
              op: 'state.add',
              slot: slot.slot,
              scope: 'conversation',
              initiator: 'system',
              key: rendered.key,
              member: rendered.member,
            }
      // One at a time: the writer serializes anyway, and the order these land
      // in is the order the slot folds them back in.
      // oxlint-disable-next-line eslint/no-await-in-loop
      await conversation.recordEvent(
        CONTEXT_STATE_APPENDED,
        CONTEXT_STATE_APPENDED_VERSION,
        payload,
        context,
      )
      written += 1
    }
  }
  return written
}
