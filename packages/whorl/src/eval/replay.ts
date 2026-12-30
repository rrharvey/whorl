/**
 * The replay driver: re-running a recorded run under a different configuration.
 *
 * A replayed run is a run. It mints its own run id, opens its own stream with
 * its own sequence numbers, and writes the same events in the same order a
 * live turn writes — because it calls the same `runTurn`. Nothing downstream
 * has to learn a new shape, and no second loop exists to drift from the first.
 *
 * Three things are held to what the recording says, and one is not.
 *
 * - **The transcript** the recorded run started from is copied into a
 *   conversation of the caller's choosing, and that copy is where the replay
 *   starts.
 * - **Every tool call** is answered from what the recording says came back. No
 *   tool runs, so a tool that changes the world cannot change it again.
 * - **The pre-assembly hooks do not run.** Whatever a hook put on the path is
 *   already on the path that was copied, so it comes along as data. There is no
 *   field here for passing hooks, which is what makes that structural rather
 *   than a rule to remember.
 * - **A run whose prompt held slot content is refused here.** A hook's other
 *   output is a slot operation, and that one does not come along: a slot's
 *   members are folded from the source conversation's own stream, and only the
 *   message path is copied. Replaying such a run from a run id alone would send
 *   the model a prompt missing whatever the slot held, and nothing downstream
 *   would say so. `replayCase` in `replay-case.ts` is the way to run one: a case
 *   carries the members the prompt held, so there is something to seed. A run
 *   that declared a slot and left it empty replays here like any other, since
 *   its prompt is one this can rebuild.
 * - **The model runs live.** That is the whole point: the model is the one
 *   impurity replay exists to expose, and it is why two replays of the same
 *   recording can differ.
 *
 * **The replay never writes into the conversation it read.** Appending there
 * would move a live person's head and put made-up messages in their tree, and
 * that property is the whole reason a replay is safe to point at production
 * traffic.
 */

import {
  openConversation,
  pathTo,
  type CommandContext,
  type ConversationWriter,
  type MessageDraft,
  type SecretHashKey,
} from '../conversation/index.js'
import { foldStream } from '../conversation/fold.js'
import type { EventId, NodeId, RunId } from '../events/index.js'
import type { ConversationScope, LogNotifier, StorageDriver } from '../log/index.js'
import {
  runTurn,
  type AssemblyConfig,
  type AssemblyPolicy,
  type ModelAdapter,
  type Renderer,
  type RunSourcedEval,
  type ModelSettings,
  type StepSettingsFunction,
  type Guardrail,
  type TransientSink,
  type TurnResult,
} from '../run/index.js'
import type { ToolEvalSpec, ToolRegistry } from '../tools/index.js'
import { entryNodeOf, heldSlotContent, readRecipes } from './entry.js'
import { loadFixtures, type FixtureSet } from './fixtures.js'
import { createReplayFulfiller } from './fulfiller.js'

/**
 * A run and the conversation to read it from. Both halves are needed: a run stream is addressed by conversation.
 *
 * @stable
 */
export interface RunAddress {
  readonly scope: ConversationScope
  readonly runId: RunId
}

/**
 * A replay could not be set up. Nothing was written.
 *
 * Thrown rather than returned, because none of these are races the caller
 * lost — each one is a request that does not describe a replay anyone could
 * run, and answering with a failed run would put a made-up run on the log.
 *
 * @advanced
 */
export class ReplayError extends Error {
  override readonly name = 'ReplayError'
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** The eval fields a caller sets, minus the two the driver knows itself. */
type EvalFields = Omit<RunSourcedEval, 'sourceRunId' | 'sourceConversationId'>

/**
 * What replaying a recorded run needs: the run, where the new run goes, and the
 * configuration under test.
 *
 * @stable
 */
export interface ReplayRequest {
  readonly driver: StorageDriver
  /** The recorded run, and the conversation whose streams and blobs hold it. */
  readonly source: RunAddress
  /**
   * Where the replayed run goes: a conversation of its own, in the same tenant
   * as the source.
   *
   * The caller names it rather than the driver minting one, because whoever
   * names it is the one who can later mark it deleted. The copied transcript is
   * someone's content, and a copy nothing can reach is worse than no copy.
   */
  readonly into: ConversationScope
  /** Keys the hash left where a secret is dropped, the same as any conversation needs. */
  readonly secretHashKey: SecretHashKey
  /** Who the replay runs as, and under which trace. `causedBy` is set by the driver. */
  readonly context: Omit<CommandContext, 'causedBy'>
  /**
   * The agent the replay runs as. The new conversation is bound to it, and the
   * run records it. Omit it and the replay names no agent.
   */
  readonly agent?: string

  // ── The configuration under test ──────────────────────────────────────────
  // Passed whole rather than as a delta over the recording. A delta needs a
  // baseline to apply to, and reading one back out of a recorded recipe is
  // the experiment machinery's job, not this one's. The delta is expressed by
  // passing something here that differs from what the recording used.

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
   * Read for two things, and never for the handlers themselves: the
   * declarations, when `assembly.tools` is left out, and the eval spec each
   * tool was registered with.
   *
   * The registry is not passed on to the loop, and not passed to the shim
   * either. Under a replay the shim answers every call, so a handler is never
   * looked up and never runs.
   */
  readonly tools?: ToolRegistry
  /**
   * How each tool matches its recorded calls, by tool name.
   *
   * These win over the spec a tool was registered with, so one replay can match
   * a tool differently without the host rewriting its registry. A tool with an
   * entry in neither place gets the strictest settings: every argument must
   * agree, and a miss fails the step.
   */
  readonly specs?: ReadonlyMap<string, ToolEvalSpec>
  /** The experiment, variant, trial, or case this replay belongs to, when it belongs to one. */
  readonly eval?: EvalFields

  readonly runId?: RunId
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly blobStatementsOver?: number
  readonly sink?: TransientSink
  readonly notifier?: LogNotifier
  readonly signal?: AbortSignal
}

/**
 * What a replay produced: the turn's result, where the replayed run is, and the
 * recorded calls it answered from.
 *
 * @stable
 */
export interface ReplayResult {
  /** What the turn did, exactly as a live turn reports it. */
  readonly result: TurnResult
  /** The replayed run, and where to read it. Hand this and {@link source} to `taintOf`. */
  readonly replay: RunAddress
  readonly source: RunAddress
  /** The recorded run's starting head, and the leaf of the copied transcript. */
  readonly entryNodeId: NodeId
  /** How many messages were copied to build the starting transcript. */
  readonly seededMessages: number
  /** Every recorded call this replay could have answered from. */
  readonly fixtures: FixtureSet
}

/**
 * Replays a recorded run and returns the run it produced.
 *
 * The conversation named by `into` is left behind, holding the copied
 * transcript and everything the replay appended. Reading it is how scores and
 * divergence are worked out afterwards, so the caller marks it deleted once
 * those are durable — not before.
 *
 * @stable
 */
export async function replayRun(request: ReplayRequest): Promise<ReplayResult> {
  const { driver, source, into } = request

  if (into.tenantId !== source.scope.tenantId) {
    throw new ReplayError(
      'cross-tenant-replay',
      `a replay stays in its source's tenant, and ${into.tenantId} is not ${source.scope.tenantId}`,
    )
  }
  if (into.conversationId === source.scope.conversationId) {
    throw new ReplayError(
      'replay-into-source',
      `a replay may not write into the conversation it reads, and ${into.conversationId} is that conversation`,
    )
  }

  const entryNodeId = await entryOf(driver, source)
  const tree = await foldStream(driver, {
    scope: 'conversation',
    tenantId: source.scope.tenantId,
    conversationId: source.scope.conversationId,
  })
  const seed = pathTo(tree, entryNodeId)
  if (seed.length === 0) {
    throw new ReplayError(
      'entry-not-in-tree',
      `the recorded run assembled from node ${entryNodeId}, which the source conversation does not hold`,
    )
  }

  const fixtures = await loadFixtures(driver, source.scope, source.runId)

  const conversation = await openConversation(driver, into, {
    secretHashKey: request.secretHashKey,
    principal: request.context.principal,
    ...(request.now === undefined ? {} : { now: request.now }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })

  try {
    const causedBy = await copyPath(conversation, seed, request.context, request.agent)
    const result = await runTurn({
      driver,
      conversation,
      context: { ...request.context, ...(causedBy === undefined ? {} : { causedBy }) },
      ...(request.agent === undefined ? {} : { agent: request.agent }),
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
      eval: {
        ...request.eval,
        sourceRunId: source.runId,
        sourceConversationId: source.scope.conversationId,
      },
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
      source,
      entryNodeId,
      seededMessages: seed.length,
      fixtures,
    }
  } finally {
    await conversation.close()
  }
}

/**
 * How each tool matches, from both places a host can say so.
 *
 * A tool is registered with its spec beside its handler, which is where a
 * tool's author writes down what an incidental argument is for that tool. This
 * request's own `specs` are what one replay wants instead, so they win.
 *
 * Reading only the request would mean a host that did exactly what registration
 * asks for got the strictest settings anyway — matched on full argument
 * equality, failing on every miss — with nothing saying its spec was skipped.
 *
 * The registry itself is not handed on. Only the specs are, which is what keeps
 * "nothing the shim holds could run a tool" true by construction.
 */
export function specsFor(
  tools: ToolRegistry | undefined,
  overrides: ReadonlyMap<string, ToolEvalSpec> | undefined,
): ReadonlyMap<string, ToolEvalSpec> {
  const specs = new Map<string, ToolEvalSpec>()
  for (const declaration of tools?.declarations ?? []) {
    const registered = tools?.get(declaration.name)?.evalSpec
    if (registered !== undefined) specs.set(declaration.name, registered)
  }
  for (const [name, spec] of overrides ?? []) specs.set(name, spec)
  return specs
}

/**
 * The node the recorded run started from, once the run is one a bare replay can
 * rebuild the prompt for.
 *
 * The refusal below is still here, and it is still right for this entry point.
 * A bare replay is handed a run id and nothing else, so a slot's members —
 * folded from a stream it does not copy — have nowhere to come from, and the
 * replayed prompt would be short by whatever the slot held with nothing saying
 * so. What changed is that there is now somewhere for them to come from: a case
 * carries the state the prompt held, and `replayCase` in `replay-case.ts` seeds
 * it. This refusal is the honest answer for a caller that did not bring one.
 *
 * Every step's record is checked, not just the first, so the check does not rest
 * on every step of a run having recorded the same slots.
 */
async function entryOf(driver: StorageDriver, source: RunAddress): Promise<NodeId> {
  const recipes = await readRecipes(driver, source)
  const entryNodeId = entryNodeOf(recipes)
  if (entryNodeId === undefined) {
    throw new ReplayError(
      'nothing-assembled',
      `run ${source.runId} never assembled a step, so there is no transcript to replay from`,
    )
  }

  if (recipes.some(heldSlotContent)) {
    throw new ReplayError(
      'source-rendered-slots',
      `run ${source.runId} put slot content in its prompt, and a replay given only a run id` +
        ` cannot rebuild it: a slot's members are read from the source conversation's own stream,` +
        ` and only the message path is copied, so the replayed prompt would be missing what the` +
        ` slot held and nothing would say so. Capture the run as a case and replay that instead`,
    )
  }

  return entryNodeId
}

/**
 * Copies the recorded transcript into the replay's own conversation, oldest
 * first, and answers with the last event it wrote.
 *
 * The copies are new nodes with new ids. Their content parts are carried over
 * exactly as recorded, including a part that points at a blob in the source
 * conversation — resolving one is a job for a declared resolver, and inventing
 * a value here would put content in the copy that the recording never had.
 *
 * Every copy is attributed to whoever asked for the replay, because that is who
 * wrote it. The people whose messages these were did not send them again.
 *
 * With `agent`, the first copy also binds the new conversation to that agent.
 */
export async function copyPath(
  conversation: ConversationWriter,
  path: readonly MessageDraft[],
  context: Omit<CommandContext, 'causedBy'>,
  agent?: string,
): Promise<EventId | undefined> {
  let head: NodeId | undefined
  let causedBy: EventId | undefined

  for (const node of path) {
    const draft: MessageDraft = {
      role: node.role,
      parts: node.parts,
      ...(node.skills === undefined ? {} : { skills: node.skills }),
      ...(node.interrupted === undefined ? {} : { interrupted: node.interrupted }),
      ...(node.reasoning === undefined ? {} : { reasoning: node.reasoning }),
      ...(node.toolCalls === undefined ? {} : { toolCalls: node.toolCalls }),
      ...(node.toolCallId === undefined ? {} : { toolCallId: node.toolCallId }),
      ...(node.isError === undefined ? {} : { isError: node.isError }),
      ...(node.fromToolCall === undefined ? {} : { fromToolCall: node.fromToolCall }),
    }
    // One at a time: each append checks the head the one before it left.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const applied = await conversation.appendMessage({
      ...context,
      ...(causedBy === undefined ? {} : { causedBy }),
      ...(agent === undefined ? {} : { agent }),
      expectedHeadNodeId: head,
      ...draft,
    })
    if (!applied.ok) {
      throw new ReplayError(
        'seed-refused',
        `the replay's conversation refused a copied message: ${applied.reason}`,
      )
    }
    head = applied.head
    causedBy = applied.eventId
  }

  return causedBy
}
