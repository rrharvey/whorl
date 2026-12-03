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
 * A slot-bearing recipe rebuilds only as far as the pin, never the resolved
 * text — the same limit `docs/how-a-turn-runs.md` records for `/verify`
 * itself: a `ref` member's record is its pin, not its bytes, so a full rebuild
 * needs the host's own resolvers, which this function does not have.
 */

import { foldStream, pathTo } from '@rrharvey/whorl-conversation'
import type { RunId } from '@rrharvey/whorl-events'
import type { ConversationScope, StorageDriver } from '@rrharvey/whorl-log'
import {
  CONTEXT_ASSEMBLED,
  DEFAULT_POLICY,
  hasValue,
  isStated,
  readStatement,
  readStream,
  renderedHash,
  resolveConfig,
  RUN_EVENT_VERSIONS,
  type ContextAssembledPayload,
  type Renderer,
  type Restated,
} from '@rrharvey/whorl-run'

export interface VerifyOptions {
  readonly renderer: Renderer
  /**
   * Not recorded — `replay` runs no estimator, so it cannot reach the payload,
   * and it plays no part in the bytes being compared. Defaults to a placeholder
   * large enough never to bind.
   */
  readonly budgetLimit?: number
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
  const events = await readStream(driver, { scope: 'run', ...scope, runId })
  const steps = events.filter((event) => event.type === CONTEXT_ASSEMBLED)
  const tree = await foldStream(driver, { scope: 'conversation', ...scope })

  const results: StepVerification[] = []
  for (const [stepIndex, assembled] of steps.entries()) {
    const rebuilds = RUN_EVENT_VERSIONS[CONTEXT_ASSEMBLED]
    if (assembled.v !== rebuilds) {
      results.push({ stepIndex, status: 'unsupported-version', recorded: assembled.v, rebuilds })
      continue
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled.payload as ContextAssembledPayload
    // Sequential: a step may fetch a blob, and later steps may point back at
    // an earlier one's statement.
    // oxlint-disable-next-line eslint/no-await-in-loop
    results.push(await rebuildStep(driver, scope, events, tree, recipe, stepIndex, options))
  }

  return { runId, steps: results, status: statusOf(results) }
}

async function rebuildStep(
  driver: StorageDriver,
  scope: ConversationScope,
  events: readonly { readonly seq: number; readonly payload: unknown }[],
  tree: Awaited<ReturnType<typeof foldStream>>,
  recipe: ContextAssembledPayload,
  stepIndex: number,
  options: VerifyOptions,
): Promise<StepVerification> {
  const prompt = await resolveRestated(
    driver,
    scope,
    events,
    recipe.systemPrompt,
    (s) => s.systemPrompt,
  )
  const tools = await resolveRestated(driver, scope, events, recipe.tools, (s) => s.tools)
  if (prompt === 'unavailable' || tools === 'unavailable') {
    return {
      stepIndex,
      status: 'unavailable',
      reason: 'the record points back at a full statement this stream does not hold',
    }
  }
  if (recipe.slots !== undefined) {
    return {
      stepIndex,
      status: 'unavailable',
      reason: "this step recorded slot members — a full rebuild needs the host's own resolvers",
    }
  }
  // This build carries one version of the policy and one of the renderer. A
  // step written under another one is not wrong, and rebuilding it with these
  // would report a mismatch that only says the code changed.
  const recordedPolicy = `${recipe.assemblyPolicyId}@${recipe.assemblyPolicyVersion}`
  const thisPolicy = `${DEFAULT_POLICY.id}@${DEFAULT_POLICY.version}`
  if (recordedPolicy !== thisPolicy) {
    return {
      stepIndex,
      status: 'unavailable',
      reason: `this step was assembled by ${recordedPolicy}, and this build rebuilds ${thisPolicy}`,
    }
  }
  if (recipe.rendererVersion !== options.renderer.version) {
    return {
      stepIndex,
      status: 'unavailable',
      reason: `this step was rendered by ${recipe.rendererVersion}, and this build renders ${options.renderer.version}`,
    }
  }

  const blocks = DEFAULT_POLICY.replay(
    {
      path: pathTo(tree, recipe.headNodeId),
      model: recipe.model,
      providerId: recipe.providerId,
      sampling: recipe.sampling,
      assembledAt: recipe.assembledAt,
      stepIndex,
      slots: [],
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
  const hash = renderedHash(rebuilt.body)
  if (hash !== recipe.renderedHash) {
    return { stepIndex, status: 'mismatch', recordedHash: recipe.renderedHash, rebuiltHash: hash }
  }
  const how = [shapeOf('prompt', recipe.systemPrompt), shapeOf('tools', recipe.tools)]
    .filter((part): part is string => part !== undefined)
    .join(', ')
  return { stepIndex, status: 'match', bytes: rebuilt.body.byteLength, how }
}

async function resolveRestated<T>(
  driver: StorageDriver,
  scope: ConversationScope,
  events: readonly { readonly seq: number; readonly payload: unknown }[],
  field: Restated<T> | undefined,
  read: (recipe: ContextAssembledPayload) => Restated<T> | undefined,
): Promise<T | undefined | 'unavailable'> {
  if (field === undefined) return undefined
  if (isStated(field)) return (await readStatement(driver, scope, field)) ?? 'unavailable'

  const carrier = events.find((event) => event.seq === field.seq)
  const stated =
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    carrier === undefined ? undefined : read(carrier.payload as ContextAssembledPayload)
  if (stated === undefined || !isStated(stated) || stated.hash !== field.hash) return 'unavailable'
  return (await readStatement(driver, scope, stated)) ?? 'unavailable'
}

function shapeOf(name: string, field: Restated<unknown> | undefined): string | undefined {
  if (field === undefined) return undefined
  if (hasValue(field)) return `${name} in full`
  return isStated(field) ? `${name} in a blob` : `${name} by pointer`
}
