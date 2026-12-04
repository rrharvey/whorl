/**
 * The context inspector: rebuild a step's `context.assembled` from the record
 * alone, and check the rebuild's hash against the one that was recorded.
 *
 * This is `examples/chat`'s `/verify` command, generalized: parameterized on
 * the renderer instead of hardcoding `@rrharvey/whorl-anthropic` — see
 * `docs/devtools.md`, "inject the renderer/adapter" — and reading the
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

import { foldStream, pathTo } from '@rrharvey/whorl-conversation'
import type { RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import {
  CONTEXT_ASSEMBLED,
  DEFAULT_POLICY,
  hasValue,
  isStated,
  readStream,
  renderedHash,
  resolveConfig,
  RUN_EVENT_VERSIONS,
  type ContextAssembledPayload,
  type Renderer,
  type Restated,
} from '@rrharvey/whorl-run'
import { resolveRestated } from './restated.js'
import { slotReader, type SlotReader, type SlotSource } from './slots.js'

export interface VerifyOptions {
  readonly renderer: Renderer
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
}

const DEFAULT_BUDGET_LIMIT = 10_000_000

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
 */
export type VerificationStatus = 'clean' | 'diverged' | 'incomplete'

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

/** Rebuilds every step of a run from the record, and checks each one's hash. */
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
 * One step's request, rebuilt from the record: the exact bytes the renderer
 * would send, as text. `status` says whether their hash is the recorded one.
 */
export type StepRequest =
  | {
      readonly stepIndex: number
      readonly status: 'match'
      readonly body: string
      /** The system section of the rebuild, one entry per part. See {@link RebuiltStep}. */
      readonly system: readonly string[]
    }
  | {
      readonly stepIndex: number
      readonly status: 'mismatch'
      /** The rebuild. Its hash is not the recorded one, so the model was sent something else. */
      readonly body: string
      readonly system: readonly string[]
      readonly recordedHash: string
      readonly rebuiltHash: string
    }
  | {
      readonly stepIndex: number
      readonly status: 'unavailable' | 'unsupported-version'
      readonly reason: string
    }

/**
 * Rebuilds one step's request and hands back its bytes as text.
 *
 * The record keeps a hash of the request and never the request itself. A
 * rebuild whose hash matches is byte for byte what the provider received,
 * including whatever wrapping the renderer put around each part.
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
  const { verification, body, system = [] } = step
  const text = body === undefined ? undefined : new TextDecoder().decode(body)
  if (verification.status === 'match' && text !== undefined) {
    return { stepIndex, status: 'match', body: text, system }
  }
  if (verification.status === 'mismatch' && text !== undefined) {
    return {
      stepIndex,
      status: 'mismatch',
      body: text,
      system,
      recordedHash: verification.recordedHash,
      rebuiltHash: verification.rebuiltHash,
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
  const unavailable = (reason: string): RebuiltStep => ({
    verification: { stepIndex, status: 'unavailable', reason },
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
  if (recipe.rendererVersion !== options.renderer.version) {
    return unavailable(
      `this step was rendered by ${recipe.rendererVersion}, and this build renders ${options.renderer.version}`,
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
  if (prompt === 'unavailable' || tools === 'unavailable' || stated === 'unavailable') {
    return unavailable('the record points back at a full statement this stream does not hold')
  }
  let slots: Parameters<typeof DEFAULT_POLICY.replay>[0]['slots'] = []
  if (stated !== undefined) {
    if (options.slots === undefined) {
      return unavailable(
        "this step recorded slot members — a full rebuild needs the agent's own resolvers",
      )
    }
    const resolved = await reader.resolve(stated)
    if (!resolved.ok) return unavailable(resolved.reason)
    slots = resolved.slots
  }
  const blocks = DEFAULT_POLICY.replay(
    {
      path: pathTo(tree, recipe.headNodeId),
      model: recipe.model,
      providerId: recipe.providerId,
      sampling: recipe.sampling,
      assembledAt: recipe.assembledAt,
      stepIndex,
      slots,
      substitutions: recipe.substitutions,
    },
    resolveConfig({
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
      // Absent on a record written before slots could go first, which is the
      // same as the old fixed place after the messages.
      ...(recipe.slotBlockPosition === undefined
        ? {}
        : { slotBlockPosition: recipe.slotBlockPosition }),
    }),
    recipe.deviations,
  )

  const rebuilt = options.renderer.render({
    model: recipe.model,
    blocks,
    sampling: recipe.sampling,
    tools: tools ?? [],
    // Off the record like the rest. Absent on a step that set none, and on
    // every record written before the field existed.
    ...(recipe.toolChoice === undefined ? {} : { toolChoice: recipe.toolChoice }),
  })
  const system = blocks
    .filter((block) => block.role === 'system')
    .flatMap((block) => block.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])))
  const hash = renderedHash(rebuilt.body)
  if (hash !== recipe.renderedHash) {
    return {
      verification: {
        stepIndex,
        status: 'mismatch',
        recordedHash: recipe.renderedHash,
        rebuiltHash: hash,
      },
      body: rebuilt.body,
      system,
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
    body: rebuilt.body,
    system,
  }
}

function shapeOf(name: string, field: Restated<unknown> | undefined): string | undefined {
  if (field === undefined) return undefined
  if (hasValue(field)) return `${name} in full`
  return isStated(field) ? `${name} in a blob` : `${name} by pointer`
}
