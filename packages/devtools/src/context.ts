/**
 * The context inspector: rebuild a step's `context.assembled` from the record
 * alone, and check the rebuild's hash against the one that was recorded.
 *
 * This is `examples/chat`'s `/verify` command, generalized: parameterized on
 * the renderer instead of hardcoding `@rharvey/whorl-anthropic`, because the
 * dev tools import no provider package — and reading the
 * conversation tree straight off the log with `foldStream` rather than through
 * a live `ConversationWriter`, so a read-only inspection needs no secret hash
 * key and opens no writer on anything.
 *
 * A step with slots needs more than the record. A `ref` member's record is
 * its pin, a pointer and a hash, never its text. So a caller that passes the
 * agent's `slots` gets those steps rebuilt in full, through the agent's own
 * resolvers, and a caller that does not gets them reported as unavailable.
 * A member whose source has changed since the step is reported the same way,
 * because the rebuilt bytes would differ for a reason that is no fault in the
 * record.
 */

import { pathTo } from '@rharvey/whorl/conversation'
import { foldStream } from '@rharvey/whorl/conversation/advanced'
import type { RunId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver } from '@rharvey/whorl/log'
import {
  CONTEXT_ASSEMBLED,
  DEFAULT_POLICY,
  hasValue,
  isStated,
  readStream,
  renderedHash,
  resolveConfig,
  RUN_EVENT_VERSIONS,
  type Block,
  type ContextAssembledPayload,
  type GuardrailNote,
  type OfferedTool,
  type RecordedDeviation,
  type RenderedMedia,
  type RenderedPart,
  type Renderer,
  type Restated,
  type ModelSettings,
  type ToolChoice,
} from '@rharvey/whorl/run'
import {
  CHARS_4,
  mediaWeight,
  readRefContent,
  keptNodes,
  skillHeldTools,
  LOAD_SKILL_TOOL,
  systemRegion,
  unknownPart,
  utf8Bytes,
  appendGuardrailNotes,
} from '@rharvey/whorl/run/advanced'
import { resolveRestated } from './restated.js'
import { summarizeContent, type ContentSummary } from './shape.js'
import { slotReader, type SlotReader, type SlotSource } from './slots.js'

/**
 * What rebuilding a run's requests needs: the renderer, and the agent's slots
 * and tools when it has them.
 *
 * @internal
 */
export interface VerifyOptions {
  readonly renderer: Renderer
  /**
   * More renderers, for steps `renderer` did not write. Each step is rebuilt by
   * whichever of `renderer` and these carries the `rendererVersion` it
   * recorded. A host whose runs use more than one provider, or that keeps an
   * older version of a renderer to read old runs, lists them here.
   */
  readonly renderers?: readonly Renderer[]
  /**
   * Not recorded — `replay` runs no estimator, so it cannot reach the payload,
   * and it plays no part in the bytes being compared. Defaults to a placeholder
   * large enough never to bind.
   */
  readonly budgetLimit?: number
  /**
   * The agent's slot declarations and resolvers. A step that recorded slots
   * rebuilds only with these, because a `ref` member's text is not on the
   * record. Without them such a step is reported as unavailable.
   */
  readonly slots?: SlotSource
  /**
   * The agent's tool declarations. Read only for `keepNewestResults`, to mark
   * the results the policy keeps when it trims old turns. The record does not
   * say which results those were, because the policy works it out again from
   * the path. Without these no block is marked kept, and the rebuild is the
   * same either way.
   */
  readonly tools?: readonly { readonly name: string; readonly keepNewestResults?: number }[]
}

const DEFAULT_BUDGET_LIMIT = 10_000_000

/**
 * Whether one step's request could be rebuilt to the same bytes, and if not, why.
 *
 * @advanced
 */
export type StepVerification =
  | {
      readonly stepIndex: number
      readonly status: 'match'
      readonly bytes: number
      readonly how: string
    }
  | {
      readonly stepIndex: number
      readonly status: 'mismatch'
      readonly recordedHash: string
      readonly rebuiltHash: string
    }
  | { readonly stepIndex: number; readonly status: 'unavailable'; readonly reason: string }
  | {
      readonly stepIndex: number
      readonly status: 'unsupported-version'
      readonly recorded: number
      readonly rebuilds: number
    }

/**
 * The one-word answer a caller gates on. `diverged` means the record and a
 * rebuild disagree — real evidence, always reported even alongside steps this
 * build could not check. `incomplete` means nothing here contradicts the
 * record, but something stopped a full check — an older schema version, a
 * pointer this stream cannot follow, or a run that assembled nothing at all.
 * The two must never collapse into one "not verified": an agent gating on
 * this needs to tell "this run's record is wrong" apart from "this build
 * cannot fully check this run."
 *
 * @advanced
 */
export type VerificationStatus = 'clean' | 'diverged' | 'incomplete'

/**
 * Whether each step of a run can be rebuilt from the log to the same bytes it sent.
 *
 * @advanced
 */
export interface RunVerification {
  readonly runId: RunId
  readonly steps: readonly StepVerification[]
  readonly status: VerificationStatus
}

function statusOf(steps: readonly StepVerification[]): VerificationStatus {
  if (steps.some((step) => step.status === 'mismatch')) return 'diverged'
  if (steps.length === 0 || steps.some((step) => step.status !== 'match')) return 'incomplete'
  return 'clean'
}

/**
 * Rebuilds every step of a run from the record, and checks each one's hash.
 *
 * @internal
 */
export async function verifyRun(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: VerifyOptions,
): Promise<RunVerification> {
  const rebuilt = await rebuildSteps(driver, scope, runId, options)
  const steps = rebuilt.map((step) => step.verification)
  return { runId, steps, status: statusOf(steps) }
}

/**
 * One part of a block, as the text the renderer was handed.
 *
 * `text` is the part's own text: a text or slot part as it stands, a tool
 * call's arguments, or a tool result's content. `bytes` counts every string of
 * the part that enters the request, which for a tool call includes its id and
 * name. That is the same count the assembly policy budgets with.
 *
 * @advanced
 */
export interface RequestPart {
  readonly kind: RenderedPart['kind']
  readonly text: string
  readonly bytes: number
  /** The recorded estimator's figure for `bytes`. Absent when this build does not carry that estimator. */
  readonly estimatedTokens?: number
  /**
   * On a part of the system section only. `config` means the text is the
   * prompt the agent configured. `assembly` means assembly added it, which is
   * the skill catalog, the date line or the notice on reading slot content and
   * tool results.
   */
  readonly origin?: 'config' | 'assembly'
  /** On a tool call and on a tool result. */
  readonly toolCallId?: string
  /** On a tool call: the tool's name. On media: the file's name, when it has one. */
  readonly name?: string
  /** On a tool result: whether the tool marked it as an error. */
  readonly isError?: boolean
  /** On a slot part: the member's key, or the slot's name. */
  readonly source?: string
  /** On a slot part: `external` or `host`. */
  readonly trust?: string
}

/**
 * One block of the request, in the order the renderer received it.
 *
 * `region` says which of the policy's three stretches the block belongs to:
 * the system section, the slot block, or the transcript of messages.
 *
 * @advanced
 */
export interface RequestBlock {
  /**
   * Where the block sits. `notes` is the user block of guardrail notes the
   * loop added at the end of the request after a guardrail asked for a retry.
   */
  readonly region: 'system' | 'slots' | 'transcript' | 'notes'
  readonly role: Block['role']
  /** The message this block was made from. Absent on the system section and the slot block. */
  readonly nodeId?: string
  /**
   * Set on a tool result the policy wrote itself, because the conversation
   * held a tool call that nothing had answered. No message stands behind it.
   */
  readonly synthesized?: true
  readonly parts: readonly RequestPart[]
  /** The sum of the parts, plus the model's stored reasoning when the block carries any. */
  readonly bytes: number
  readonly estimatedTokens?: number
  /** Bytes of stored reasoning the block carries back to the provider that wrote it. */
  readonly reasoningBytes?: number
  /** The stored reasoning itself, as recorded, and the provider it goes back to. */
  readonly reasoning?: { readonly provider: string; readonly content: ContentSummary }
  /** The renderer was told to mark this block as the end of a stretch the provider may cache. */
  readonly cacheBreakpoint?: true
  /**
   * The policy never trims this message, because a tool declares
   * `keepNewestResults` and this is one of its newest results, or the
   * assistant message that asked for one. Set only when the dev tools were
   * given the agent's tools.
   */
  readonly kept?: true
}

/**
 * What a step's `context.assembled` record states about the request, read
 * straight off the record. A step that cannot be rebuilt still has these.
 *
 * @advanced
 */
export interface StepRecord {
  readonly model: string
  readonly providerId: string
  readonly modelSettings: ModelSettings
  /** Absent when the step set none, which sends no tool choice at all. */
  readonly toolChoice?: ToolChoice
  /** The JSON Schema the step's reply had to match. Absent when the reply was free text. */
  readonly replySchema?: Readonly<Record<string, unknown>>
  /** The assembly policy as `id@version`. */
  readonly assemblyPolicy: string
  readonly rendererVersion: string
  readonly budgetEstimatorVersion: string
  readonly systemPromptVersion?: string
  readonly includeDate: boolean
  /** False only when the agent switched the notice on reading slot content off. */
  readonly dataNotice: boolean
  readonly slotBlockPosition: 'before' | 'after'
  readonly contextIntegrity: string
  /** Where the record says the cache marker went. */
  readonly cacheBreakpoint?: ContextAssembledPayload['cacheBreakpoint']
  readonly headNodeId: string
  readonly assembledAt: number
  /** The hash of the bytes that were sent. */
  readonly renderedHash: string
  /** Everything assembly did that the conversation tree does not imply, as recorded. */
  readonly deviations: readonly RecordedDeviation[]
  /** The guardrail notes the loop added to the end of the request, as sent. Absent when there were none. */
  readonly guardrailNotes?: readonly GuardrailNote[]
  /** Each stretch of messages a summary stood in for, by the ids of its first and last message and of the summary. */
  readonly substitutions: ContextAssembledPayload['substitutions']
  /** The proposal hooks that ran, as recorded. Absent when none did. */
  readonly proposalHookVersions?: ContextAssembledPayload['proposalHookVersions']
  readonly reducerVersion: string
  readonly resolverVersions: readonly string[]
  readonly memberRendererVersions?: readonly string[]
  readonly toolSchemaVersions: readonly string[]
  readonly placementPolicy: ContextAssembledPayload['placementPolicy']
  readonly slotOrderingVersions: readonly string[]
  readonly restatementSteps: ContextAssembledPayload['restatementSteps']
  readonly includeInterrupted: boolean
  /** The seed assembly drew from, when it drew from one. */
  readonly rngSeed?: string
  /** The skill catalog as the record holds it: the list, or a pointer back to the step that stated it. */
  readonly skills?: ContextAssembledPayload['skills']
}

/** The parts of a rebuilt request that a match and a mismatch both carry. */
interface RebuiltRequest {
  /** The rebuilt request body, as text. */
  readonly body: string
  /** The system section of the rebuild, one entry per part. See {@link RebuiltStep}. */
  readonly system: readonly string[]
  /** Every block the renderer was handed, in order. */
  readonly blocks: readonly RequestBlock[]
  /** The tools the request offered. */
  readonly tools: readonly OfferedTool[]
  /**
   * The agent's tools a skill held back on this step, because the skill was
   * not loaded. Absent when no skill held one back.
   */
  readonly heldTools?: readonly HeldTool[]
  readonly record: StepRecord
}

/**
 * A tool a skill held back on one step: its name, and the skills whose load would offer it.
 *
 * @internal
 */
export interface HeldTool {
  readonly name: string
  readonly skills: readonly string[]
}

/**
 * One step's request, rebuilt from the record: the exact bytes the renderer
 * would send, as text, and the blocks they were rendered from. `status` says
 * whether the bytes' hash is the recorded one.
 *
 * @advanced
 */
export type StepRequest =
  | ({ readonly stepIndex: number; readonly status: 'match' } & RebuiltRequest)
  | ({
      readonly stepIndex: number
      /** The rebuild's hash is not the recorded one, so the model was sent something else. */
      readonly status: 'mismatch'
      readonly recordedHash: string
      readonly rebuiltHash: string
    } & RebuiltRequest)
  | {
      readonly stepIndex: number
      readonly status: 'unavailable' | 'unsupported-version'
      readonly reason: string
      /** What the record states. Absent when the record itself could not be read. */
      readonly record?: StepRecord
      /**
       * The step's system section, exactly as it was sent: the agent's prompt,
       * the date line and the notice on reading slot content and tool results.
       *
       * The section reads only what the record states, and never a slot's
       * text. So a step whose slot source has changed since it ran still has
       * it. Absent when the step has no system section, when the record names
       * a policy this build does not carry, or when it points back at a
       * statement the stream does not hold.
       */
      readonly systemBlock?: RequestBlock
    }

/**
 * Rebuilds one step's request and hands back its bytes as text.
 *
 * The record keeps a hash of the request and never the request itself. A
 * rebuild whose hash matches is byte for byte what the provider received,
 * including whatever wrapping the renderer put around each part.
 *
 * @internal
 */
export async function stepRequest(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  stepIndex: number,
  options: VerifyOptions,
): Promise<StepRequest> {
  const rebuilt = await rebuildSteps(driver, scope, runId, options, stepIndex)
  const step = rebuilt.find((each) => each.verification.stepIndex === stepIndex)
  if (step === undefined) {
    return { stepIndex, status: 'unavailable', reason: `the run has no step ${stepIndex}` }
  }
  const { verification, body, record } = step
  const text = body === undefined ? undefined : new TextDecoder().decode(body)
  if (text !== undefined && record !== undefined) {
    const request: RebuiltRequest = {
      body: text,
      system: step.system ?? [],
      blocks: step.blocks ?? [],
      tools: step.tools ?? [],
      ...(step.heldTools === undefined || step.heldTools.length === 0
        ? {}
        : { heldTools: step.heldTools }),
      record,
    }
    if (verification.status === 'match') return { stepIndex, status: 'match', ...request }
    if (verification.status === 'mismatch') {
      return {
        stepIndex,
        status: 'mismatch',
        recordedHash: verification.recordedHash,
        rebuiltHash: verification.rebuiltHash,
        ...request,
      }
    }
  }
  if (verification.status === 'unsupported-version') {
    return {
      stepIndex,
      status: 'unsupported-version',
      reason: `the step was recorded as version ${verification.recorded} and this build rebuilds version ${verification.rebuilds}`,
    }
  }
  return {
    stepIndex,
    status: 'unavailable',
    reason: verification.status === 'unavailable' ? verification.reason : 'nothing was rebuilt',
    ...(record === undefined ? {} : { record }),
    ...(step.systemBlock === undefined ? {} : { systemBlock: step.systemBlock }),
  }
}

interface RebuiltStep {
  readonly verification: StepVerification
  /** The rebuilt request. Absent when nothing could be rebuilt. */
  readonly body?: Uint8Array
  /**
   * The text of the rebuild's system section, one entry per part: the agent's
   * prompt, the date line when there is one, and the notice on reading slot
   * content and tool results. The record stores only the prompt as the agent
   * configured it, so this is the one place the dev tools can show the rest.
   *
   * Taken from the policy's blocks, before the renderer. The parts are the
   * same at every provider, and each renderer joins them its own way.
   */
  readonly system?: readonly string[]
  /** The blocks the policy handed the renderer, described for a reader. */
  readonly blocks?: readonly RequestBlock[]
  /** The tools the record states the request offered. */
  readonly tools?: readonly OfferedTool[]
  /** The tools a skill held back on this step. */
  readonly heldTools?: readonly HeldTool[]
  /** What the record states. Absent only when the record is a version this build cannot read. */
  readonly record?: StepRecord
  /** On a step that could not be rebuilt: its system section, when the record gives it. */
  readonly systemBlock?: RequestBlock
}

/**
 * Rebuilds the run's steps in order. With `only`, stops after that step, but
 * still walks the ones before it, because a step may point back at an earlier
 * step's statement.
 */
async function rebuildSteps(
  driver: StorageDriver,
  scope: ConversationScope,
  runId: RunId,
  options: VerifyOptions,
  only?: number,
): Promise<readonly RebuiltStep[]> {
  const events = await readStream(driver, { scope: 'run', ...scope, runId })
  const steps = events.filter((event) => event.type === CONTEXT_ASSEMBLED)
  const tree = await foldStream(driver, { scope: 'conversation', ...scope })
  const reader = slotReader(options.slots)

  const results: RebuiltStep[] = []
  for (const [stepIndex, assembled] of steps.entries()) {
    if (only !== undefined && stepIndex > only) break
    if (only !== undefined && stepIndex < only) continue
    const rebuilds = RUN_EVENT_VERSIONS[CONTEXT_ASSEMBLED]
    if (assembled.v !== rebuilds) {
      results.push({
        verification: { stepIndex, status: 'unsupported-version', recorded: assembled.v, rebuilds },
      })
      continue
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled.payload as ContextAssembledPayload
    // Sequential: a step may fetch a blob, and later steps may point back at
    // an earlier one's statement.
    results.push(
      // oxlint-disable-next-line eslint/no-await-in-loop
      await rebuildStep(driver, scope, events, tree, recipe, stepIndex, options, reader),
    )
  }
  return results
}

async function rebuildStep(
  driver: StorageDriver,
  scope: ConversationScope,
  events: readonly { readonly seq: number; readonly payload: unknown }[],
  tree: Awaited<ReturnType<typeof foldStream>>,
  recipe: ContextAssembledPayload,
  stepIndex: number,
  options: VerifyOptions,
  reader: SlotReader,
): Promise<RebuiltStep> {
  const record = recordOf(recipe)
  // A step that cannot be rebuilt in full may still carry its system section,
  // so every refusal after that section is known hands it along.
  let systemBlock: RequestBlock | undefined
  const unavailable = (reason: string): RebuiltStep => ({
    verification: { stepIndex, status: 'unavailable', reason },
    record,
    ...(systemBlock === undefined ? {} : { systemBlock }),
  })
  // This build carries one version of the policy and one of the renderer. A
  // step written under another one is not wrong, and rebuilding it with these
  // would report a mismatch that only says the code changed.
  const recordedPolicy = `${recipe.assemblyPolicyId}@${recipe.assemblyPolicyVersion}`
  const thisPolicy = `${DEFAULT_POLICY.id}@${DEFAULT_POLICY.version}`
  if (recordedPolicy !== thisPolicy) {
    return unavailable(
      `this step was assembled by ${recordedPolicy}, and this build rebuilds ${thisPolicy}`,
    )
  }
  const prompt = await resolveRestated(
    driver,
    scope,
    events,
    recipe.systemPrompt,
    (s) => s.systemPrompt,
  )
  const tools = await resolveRestated(driver, scope, events, recipe.tools, (s) => s.tools)
  const stated = await resolveRestated(driver, scope, events, recipe.slots, (s) => s.slots)
  const skills = await resolveRestated(driver, scope, events, recipe.skills, (s) => s.skills)
  if (
    prompt === 'unavailable' ||
    tools === 'unavailable' ||
    stated === 'unavailable' ||
    skills === 'unavailable'
  ) {
    return unavailable('the record points back at a full statement this stream does not hold')
  }
  const config = resolveConfig({
    budgetLimit: options.budgetLimit ?? DEFAULT_BUDGET_LIMIT,
    ...(prompt === undefined
      ? {}
      : { systemPrompt: { text: prompt, version: recipe.systemPromptVersion ?? '' } }),
    includeDate: recipe.includeDate,
    includeInterrupted: recipe.includeInterrupted,
    restatementSteps: recipe.restatementSteps,
    placementPolicy: recipe.placementPolicy,
    // The notice names tool results when the step offered a tool, so the
    // rebuild needs the tools the record states. It reads only how many
    // there are. The fields a declaration has beyond what was offered never
    // reach the payload, so these stand-ins cannot change a byte.
    tools: (tools ?? []).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      schemaVersion: '',
      effectful: false,
    })),
    ...(recipe.dataNotice === false ? { dataNotice: false } : {}),
    // The catalog the system part listed. Whether it was there also decides
    // which tool results the policy left unescaped.
    ...(skills === undefined ? {} : { skills }),
    // Absent on a record written before slots could go first, which is the
    // same as the old fixed place after the messages.
    ...(recipe.slotBlockPosition === undefined
      ? {}
      : { slotBlockPosition: recipe.slotBlockPosition }),
  })
  // The system section reads only the prompt, the skill catalog, the clock,
  // each slot's trust and how many tools there are. The record states all of them, so the
  // section comes out exact even when a slot's text can no longer be read.
  systemBlock = describeBlocks(
    systemRegion({ assembledAt: recipe.assembledAt, slots: stated ?? [] }, config),
    false,
    prompt,
    recipe.budgetEstimatorVersion,
    new Set(),
  )[0]
  const known = [options.renderer, ...(options.renderers ?? [])]
  const renderer = known.find((candidate) => candidate.version === recipe.rendererVersion)
  if (renderer === undefined) {
    return unavailable(
      `this step was rendered by ${recipe.rendererVersion}, and this build renders ${[...new Set(known.map((candidate) => candidate.version))].join(', ')}`,
    )
  }
  let slots: Parameters<typeof DEFAULT_POLICY.replay>[0]['slots'] = []
  if (stated !== undefined) {
    if (options.slots === undefined) {
      return unavailable(
        'its slots can only be read again by the agent that ran it, and the config of this server has no slots for that agent',
      )
    }
    const resolved = await reader.resolve(stated)
    if (!resolved.ok) return unavailable(resolved.reason)
    slots = resolved.slots
  }
  const path = pathTo(tree, recipe.headNodeId)
  const blocks = DEFAULT_POLICY.replay(
    {
      path,
      // The files on the path, read back from the conversation the same way
      // the run loop read them before the step.
      refContent: await readRefContent(driver, scope, path),
      model: recipe.model,
      providerId: recipe.providerId,
      modelSettings: recipe.modelSettings,
      assembledAt: recipe.assembledAt,
      stepIndex,
      slots,
      substitutions: recipe.substitutions,
    },
    config,
    recipe.deviations,
  )

  // The loop adds a retry's notes after the policy decided, so the rebuild
  // adds the recorded notes the same way.
  const notes = recipe.guardrailNotes ?? []
  const sent = appendGuardrailNotes(blocks, notes)
  const rebuilt = renderer.render({
    model: recipe.model,
    blocks: sent,
    modelSettings: recipe.modelSettings,
    tools: tools ?? [],
    // Off the record like the rest. Absent on a step that set none, and on
    // every record written before the field existed.
    ...(recipe.toolChoice === undefined ? {} : { toolChoice: recipe.toolChoice }),
    ...(recipe.replySchema === undefined ? {} : { replySchema: recipe.replySchema }),
  })
  const system = blocks
    .filter((block) => block.role === 'system')
    .flatMap((block) => block.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])))
  const described = {
    body: rebuilt.body,
    system,
    blocks: describeBlocks(
      sent,
      notes.length > 0,
      prompt,
      recipe.budgetEstimatorVersion,
      keptOnPath(tree, recipe, options.tools),
    ),
    tools: tools ?? [],
    heldTools: heldOnPath(tree, recipe, skills ?? [], tools ?? [], options.tools),
    record,
  }
  const hash = renderedHash(rebuilt.body)
  if (hash !== recipe.renderedHash) {
    return {
      verification: {
        stepIndex,
        status: 'mismatch',
        recordedHash: recipe.renderedHash,
        rebuiltHash: hash,
      },
      ...described,
    }
  }
  const how = [
    shapeOf('prompt', recipe.systemPrompt),
    shapeOf('tools', recipe.tools),
    shapeOf('slots', recipe.slots),
  ]
    .filter((part): part is string => part !== undefined)
    .join(', ')
  return {
    verification: { stepIndex, status: 'match', bytes: rebuilt.body.byteLength, how },
    ...described,
  }
}

/** The fields of a `context.assembled` record that say how the request was built. */
function recordOf(recipe: ContextAssembledPayload): StepRecord {
  return {
    model: recipe.model,
    providerId: recipe.providerId,
    modelSettings: recipe.modelSettings,
    ...(recipe.toolChoice === undefined ? {} : { toolChoice: recipe.toolChoice }),
    ...(recipe.replySchema === undefined ? {} : { replySchema: recipe.replySchema }),
    assemblyPolicy: `${recipe.assemblyPolicyId}@${recipe.assemblyPolicyVersion}`,
    rendererVersion: recipe.rendererVersion,
    budgetEstimatorVersion: recipe.budgetEstimatorVersion,
    ...(recipe.systemPromptVersion === undefined
      ? {}
      : { systemPromptVersion: recipe.systemPromptVersion }),
    includeDate: recipe.includeDate,
    dataNotice: recipe.dataNotice !== false,
    // Absent on a record written before slots could go first, which is the
    // same as the old fixed place after the messages.
    slotBlockPosition: recipe.slotBlockPosition ?? 'after',
    contextIntegrity: recipe.contextIntegrity,
    ...(recipe.cacheBreakpoint === undefined ? {} : { cacheBreakpoint: recipe.cacheBreakpoint }),
    headNodeId: recipe.headNodeId,
    assembledAt: recipe.assembledAt,
    renderedHash: recipe.renderedHash,
    deviations: recipe.deviations,
    ...(recipe.guardrailNotes === undefined ? {} : { guardrailNotes: recipe.guardrailNotes }),
    substitutions: recipe.substitutions,
    ...(recipe.proposalHookVersions === undefined
      ? {}
      : { proposalHookVersions: recipe.proposalHookVersions }),
    reducerVersion: recipe.reducerVersion,
    resolverVersions: recipe.resolverVersions,
    ...(recipe.memberRendererVersions === undefined
      ? {}
      : { memberRendererVersions: recipe.memberRendererVersions }),
    toolSchemaVersions: recipe.toolSchemaVersions,
    placementPolicy: recipe.placementPolicy,
    slotOrderingVersions: recipe.slotOrderingVersions,
    restatementSteps: recipe.restatementSteps,
    includeInterrupted: recipe.includeInterrupted,
    ...(recipe.rngSeed === undefined ? {} : { rngSeed: recipe.rngSeed }),
    ...(recipe.skills === undefined ? {} : { skills: recipe.skills }),
  }
}

/**
 * Describes the policy's blocks for a reader: which region each is in, what
 * each part says, and what each weighs.
 *
 * The token figure is the recorded estimator's, and it is an estimate. This
 * build carries one estimator. A step measured by another gets byte counts
 * and no token figure, because a figure from the wrong estimator would not be
 * the one the budget used.
 */
function describeBlocks(
  blocks: readonly Block[],
  endsWithNotes: boolean,
  configuredPrompt: string | undefined,
  estimatorVersion: string,
  kept: ReadonlySet<string>,
): readonly RequestBlock[] {
  const measure =
    estimatorVersion === CHARS_4.version
      ? (bytes: number): number => CHARS_4.measure(bytes)
      : undefined
  return blocks.map((block, at): RequestBlock => {
    const region = endsWithNotes && at === blocks.length - 1 ? 'notes' : regionOf(block)
    const parts = block.parts.map((part): RequestPart => {
      const bytes = partBytes(part)
      return {
        ...describePart(part),
        bytes,
        ...(measure === undefined ? {} : { estimatedTokens: measure(bytes) }),
        ...(region === 'system' && part.kind === 'text'
          ? { origin: part.text === configuredPrompt ? ('config' as const) : ('assembly' as const) }
          : {}),
      }
    })
    const reasoningBytes = block.reasoning?.block.bytes
    const bytes = parts.reduce((sum, part) => sum + part.bytes, 0) + (reasoningBytes ?? 0)
    // The policy measures each part and the reasoning on their own and adds
    // the results, so this adds the same way and lands on the same figure.
    const estimatedTokens =
      measure === undefined
        ? undefined
        : parts.reduce((sum, part) => sum + (part.estimatedTokens ?? 0), 0) +
          (reasoningBytes === undefined ? 0 : measure(reasoningBytes))
    return {
      region,
      role: block.role,
      ...(block.nodeId === undefined ? {} : { nodeId: block.nodeId }),
      ...(region === 'transcript' && block.nodeId === undefined
        ? { synthesized: true as const }
        : {}),
      parts,
      bytes,
      ...(estimatedTokens === undefined ? {} : { estimatedTokens }),
      ...(reasoningBytes === undefined ? {} : { reasoningBytes }),
      ...(block.reasoning === undefined
        ? {}
        : {
            reasoning: {
              provider: block.reasoning.provider,
              content: summarizeContent(block.reasoning.block),
            },
          }),
      ...(block.cacheBreakpoint === true ? { cacheBreakpoint: true as const } : {}),
      ...(block.nodeId !== undefined && kept.has(block.nodeId) ? { kept: true as const } : {}),
    }
  })
}

/**
 * The messages the policy keeps from trimming on this step: the newest
 * results of each tool that declares `keepNewestResults`, with the messages
 * that asked for them. The same rule the policy runs, over the same path.
 */
/**
 * The tools a skill held back on the step, worked out the way the run loop
 * does: from the skills the record lists and the kept loads on the path.
 *
 * How many loads stay kept is the `load_skill` tool's `keepNewestResults`,
 * which only the agent's own tools carry. Without them every load counts. A
 * tool the step offered is never listed, whatever the count says.
 */
function heldOnPath(
  tree: Awaited<ReturnType<typeof foldStream>>,
  recipe: ContextAssembledPayload,
  skills: Parameters<typeof skillHeldTools>[0],
  offered: readonly OfferedTool[],
  tools: VerifyOptions['tools'],
): readonly HeldTool[] {
  if (!skills.some((skill) => (skill.tools ?? []).length > 0)) return []
  const limit =
    tools?.find((tool) => tool.name === LOAD_SKILL_TOOL)?.keepNewestResults ??
    Number.POSITIVE_INFINITY
  const held = skillHeldTools(skills, pathTo(tree, recipe.headNodeId), limit)
  const names = new Set(offered.map((tool) => tool.name))
  return [...held]
    .filter(([name]) => !names.has(name))
    .map(([name, owners]) => ({ name, skills: owners }))
}

function keptOnPath(
  tree: Awaited<ReturnType<typeof foldStream>>,
  recipe: ContextAssembledPayload,
  tools: VerifyOptions['tools'],
): ReadonlySet<string> {
  const keep = new Map<string, number>()
  for (const tool of tools ?? []) {
    if (tool.keepNewestResults !== undefined) keep.set(tool.name, tool.keepNewestResults)
  }
  if (keep.size === 0) return new Set()
  const path = pathTo(tree, recipe.headNodeId).filter(
    (node) => recipe.includeInterrupted || node.interrupted !== true,
  )
  return keptNodes(path, keep)
}

/**
 * The region a block belongs to. The system section is the only place a
 * system block comes from, and the slot block is the only place a slot part
 * comes from. Everything else is the transcript.
 */
function regionOf(block: Block): RequestBlock['region'] {
  if (block.role === 'system') return 'system'
  return block.parts.some((part) => part.kind === 'data') ? 'slots' : 'transcript'
}

/** A file as the request view shows it: its type, name and size, since its bytes are base64. */
function mediaMarker(part: RenderedMedia): string {
  return `[${part.mediaType}${part.name === undefined ? '' : ` ${part.name}`}, ${part.bytes} bytes]`
}

function describePart(part: RenderedPart): Omit<RequestPart, 'bytes'> {
  switch (part.kind) {
    case 'text':
      return { kind: 'text', text: part.text }
    case 'tool-call':
      return {
        kind: 'tool-call',
        text: part.arguments,
        toolCallId: part.toolCallId,
        name: part.name,
      }
    case 'tool-result':
      return {
        kind: 'tool-result',
        // The files ride with the result. Each shows as a marker after the text.
        text: part.content + (part.media ?? []).map(mediaMarker).join(''),
        toolCallId: part.toolCallId,
        isError: part.isError,
      }
    case 'data':
      return { kind: 'data', text: part.text, source: part.source, trust: part.trust }
    // The bytes are in the request body. The part shows what they are.
    case 'media':
      return {
        kind: 'media',
        text: `[${part.mediaType}, ${part.bytes} bytes]`,
        ...(part.name === undefined ? {} : { name: part.name }),
      }
    default:
      return unknownPart(part)
  }
}

/** Every string of a part that enters the request, in bytes. The policy's budget counts the same strings. */
function partBytes(part: RenderedPart): number {
  switch (part.kind) {
    case 'text':
    case 'data':
      return utf8Bytes(part.text)
    case 'tool-call':
      return utf8Bytes(part.toolCallId) + utf8Bytes(part.name) + utf8Bytes(part.arguments)
    case 'tool-result':
      return (
        utf8Bytes(part.toolCallId) +
        utf8Bytes(part.content) +
        (part.media ?? []).reduce((sum, each) => sum + mediaWeight(each), 0)
      )
    // The stand-in the policy's budget counts in place of the base64.
    case 'media':
      return mediaWeight(part)
    default:
      return unknownPart(part)
  }
}

function shapeOf(name: string, field: Restated<unknown> | undefined): string | undefined {
  if (field === undefined) return undefined
  if (hasValue(field)) return `${name} in full`
  return isStated(field) ? `${name} in a blob` : `${name} by pointer`
}
