/**
 * Divergence taint: where a replayed run stopped being comparable to the
 * recording it came from.
 *
 * A replay is not expected to repeat its recording. Different arguments, extra
 * calls, a different answer — often that difference is the thing an experiment
 * set out to measure. What weakens is the comparison: once the replay has
 * departed, "it matched the recorded answer" stops meaning what it meant.
 *
 * So this marks the first step that departed, and every step after it. Three
 * things count as departing.
 *
 * - **A tool call the shim answered without a recording that matched it well.**
 *   A stand-in result, a miss, or a match at some weaker tier than `identity`.
 *   The recording did not say that is what happened.
 * - **The model's message differing from the recorded message at the same
 *   step**, compared by the hashes the content parts already carry.
 * - **The framework refusing a call here that it did not refuse there**, or
 *   refusing a different one. A refused call never reaches the shim, so no
 *   fixture answers it and nothing above would notice — and refusing a call the
 *   recording ran is exactly what "replay it with that tool taken away" does.
 *
 * **Taint stops nothing.** It is computed after the fact, from two logs that
 * are already written, and there is nowhere for it to change what a run does
 * even if someone wanted it to. A tainted run is valid, complete, and scorable;
 * a scorer decides what to make of it. Metrics about the shape of a trajectory
 * usually ignore it, and metrics about matching the recorded answer usually
 * stop at it.
 *
 * Nothing here is written to a log. What taints is local code that can be
 * revised, unlike a permanent event, which is why {@link TAINT_VERSION} rides
 * along: a change to what counts as departing changes every number computed
 * from it, and a number has to say which rules produced it.
 */

import { MESSAGE_APPENDED, type MessageNode } from '../conversation/index.js'
import type { EventId, RunId, StepId, ToolCallId } from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import {
  MODEL_RESPONSE_COMPLETED,
  readStream,
  STEP_STARTED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type Failure,
  type FulfilledBy,
  type StepStartedPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import type { RunAddress } from './replay.js'

/**
 * Which rules produced a taint record.
 *
 * Bump it whenever what counts as departing changes. Two records made under
 * different versions are two different measurements and do not compare.
 *
 * It moved to 2 when refused calls started counting. Under version 1 a step
 * whose only difference was a call the framework turned down read as clean.
 *
 * @internal
 */
export const TAINT_VERSION = 2

/**
 * The tiers that leave a comparison intact: a recorded call that agreed on
 * every argument, or on the arguments the tool calls its identity.
 *
 * Written out rather than reusing the list of tiers a replay can produce. The
 * two happen to hold the same values today and mean different things — one is
 * what this build implements, the other is what "identity tier or better"
 * means. A weaker tier added later belongs in the first list and not this one.
 */
const UNWEAKENED_TIERS: ReadonlySet<string> = new Set(['exact', 'identity'])

/**
 * What departed at a step.
 *
 * @stable
 */
export type TaintCause =
  /** A tool call was answered by something other than a well-matched recording. */
  | 'fixture'
  /** The model said something other than what the recording has at this step. */
  | 'message'
  /** The framework refused a call at this step that it did not refuse in the recording. */
  | 'denial'

/**
 * Whether one step of a replay departed from the recording, and what departed.
 *
 * @stable
 */
export interface StepTaint {
  readonly stepIndex: number
  /** True at the first step that departed and at every step after it. */
  readonly tainted: boolean
  /** What departed here. Empty on a step that carries the mark from an earlier one. */
  readonly causes: readonly TaintCause[]
}

/**
 * Where a replay departed from the run it replayed, step by step.
 *
 * @stable
 */
export interface RunTaint {
  /** Which rules produced this. See {@link TAINT_VERSION}. */
  readonly version: number
  readonly replayRunId: RunId
  readonly sourceRunId: RunId
  /** Whether the replay departed anywhere. Here so nothing has to test a step number for truth. */
  readonly tainted: boolean
  /**
   * Where it first departed, absent when it never did.
   *
   * A step number, so `0` is a real answer and means the very first step
   * departed. Read {@link tainted}, or compare this against `undefined` — a
   * plain truthiness check calls the worst case clean.
   */
  readonly firstTaintedStep?: number
  /** One entry per step the replay started, in order. */
  readonly steps: readonly StepTaint[]
}

/**
 * Compares a replayed run to the run it replayed, step by step.
 *
 * Both sides are named by the caller rather than read out of the replay's own
 * provenance, so this also compares two runs that are not a replay and its
 * source — two variants of the same case, say.
 *
 * @stable
 */
export async function taintOf(
  driver: StorageDriver,
  replay: RunAddress,
  source: RunAddress,
): Promise<RunTaint> {
  const [replayed, recorded] = await Promise.all([readRun(driver, replay), readRun(driver, source)])

  const steps: StepTaint[] = []
  let firstTaintedStep: number | undefined

  for (const stepIndex of replayed.steps) {
    const causes: TaintCause[] = []
    if ((replayed.answers.get(stepIndex) ?? []).some(weakened)) causes.push('fixture')
    if (replayed.messages.get(stepIndex) !== recorded.messages.get(stepIndex))
      causes.push('message')
    if (replayed.denials.get(stepIndex) !== recorded.denials.get(stepIndex)) causes.push('denial')
    if (causes.length > 0 && firstTaintedStep === undefined) firstTaintedStep = stepIndex
    steps.push({ stepIndex, tainted: firstTaintedStep !== undefined, causes })
  }

  return {
    version: TAINT_VERSION,
    replayRunId: replay.runId,
    sourceRunId: source.runId,
    tainted: firstTaintedStep !== undefined,
    ...(firstTaintedStep === undefined ? {} : { firstTaintedStep }),
    steps,
  }
}

/** A shim answer that leaves the comparison weaker than it was. */
function weakened(fulfilledBy: FulfilledBy): boolean {
  const { fixture } = fulfilledBy
  // No fixture block at all is a stand-in result or a miss: an answer with no
  // recorded call behind it, which is further from the recording than any
  // matched call could be.
  return fixture === undefined || !UNWEAKENED_TIERS.has(fixture.matchTier)
}

/** One run's log, reduced to the four things a comparison needs. */
interface RunReading {
  /** Every step the run started, in the order it started them. */
  readonly steps: readonly number[]
  /** Per step, how each of its tool calls was answered — only the ones the shim answered. */
  readonly answers: ReadonlyMap<number, readonly FulfilledBy[]>
  /** Per step, the hash of what the model said. Absent for a step whose model call never answered. */
  readonly messages: ReadonlyMap<number, string>
  /**
   * Per step, the calls the framework refused, as one string to compare: the
   * tool's name and the reason, in the order they were refused. Absent for a
   * step where nothing was refused, which is most of them.
   */
  readonly denials: ReadonlyMap<number, string>
}

/**
 * Reads one run's stream and its conversation's, and joins them.
 *
 * The join is needed because the model's output is not on the run's stream. It
 * rides `message.appended` on the conversation, and that event points back at
 * the `model.response.completed` that produced it — which is the event carrying
 * the step. So: step id to step number from `step.started`, response event id
 * to step number from `model.response.completed`, and then every appended
 * message that names one of those responses.
 */
async function readRun(driver: StorageDriver, address: RunAddress): Promise<RunReading> {
  const { tenantId, conversationId } = address.scope
  const [runEvents, treeEvents] = await Promise.all([
    readStream(driver, { scope: 'run', tenantId, conversationId, runId: address.runId }),
    readStream(driver, { scope: 'conversation', tenantId, conversationId }),
  ])

  const steps: number[] = []
  const stepOfId = new Map<StepId, number>()
  const stepOfResponse = new Map<EventId, number>()
  const answers = new Map<number, FulfilledBy[]>()
  const refused = new Map<number, string[]>()
  // A denial says why but not which tool, so the name comes off the request
  // that asked for the call. Both are on this stream, request first.
  const nameOfCall = new Map<ToolCallId, string>()

  for (const event of runEvents) {
    const { stepId } = event
    if (stepId === undefined) continue

    if (event.type === STEP_STARTED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { stepIndex } = event.payload as StepStartedPayload
      steps.push(stepIndex)
      stepOfId.set(stepId, stepIndex)
      continue
    }

    // Every step's own `step.started` comes first on this stream, so this
    // always finds one. An event naming a step that never started would be a
    // stream written by something other than the loop, and it is dropped
    // rather than guessed at.
    const stepIndex = stepOfId.get(stepId)
    if (stepIndex === undefined) continue

    if (event.type === MODEL_RESPONSE_COMPLETED) {
      stepOfResponse.set(event.id, stepIndex)
      continue
    }

    if (event.type === TOOL_CALL_REQUESTED && event.toolCallId !== undefined) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      nameOfCall.set(event.toolCallId, (event.payload as ToolCallRequestedPayload).name)
      continue
    }

    if (event.type === TOOL_CALL_DENIED) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { code } = event.payload as Failure
      const name = event.toolCallId === undefined ? '' : (nameOfCall.get(event.toolCallId) ?? '')
      const refusals = refused.get(stepIndex)
      if (refusals === undefined) refused.set(stepIndex, [`${name}:${code}`])
      else refusals.push(`${name}:${code}`)
      continue
    }

    if (event.type === TOOL_CALL_COMPLETED || event.type === TOOL_CALL_FAILED) {
      // Both payloads carry the field, required on one and optional on the
      // other, and only the field is wanted here.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const { fulfilledBy } = event.payload as { readonly fulfilledBy?: FulfilledBy }
      // A call the shim did not answer is a live one, and a denial has no
      // `fulfilledBy` at all — the framework refused it over this run's own
      // configuration, which is not a fact read back from the recording.
      if (fulfilledBy?.kind !== 'system') continue
      const recorded = answers.get(stepIndex)
      if (recorded === undefined) answers.set(stepIndex, [fulfilledBy])
      else recorded.push(fulfilledBy)
    }
  }

  const messages = new Map<number, string>()
  for (const event of treeEvents) {
    if (event.type !== MESSAGE_APPENDED || event.causedBy === undefined) continue
    const stepIndex = stepOfResponse.get(event.causedBy)
    if (stepIndex === undefined) continue
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const node = event.payload as MessageNode
    if (node.role === 'assistant') messages.set(stepIndex, contentHash(node))
  }

  const denials = new Map<number, string>()
  for (const [stepIndex, refusals] of refused) denials.set(stepIndex, refusals.join('\n'))

  return { steps, answers, messages, denials }
}

/**
 * What the model said at a step, as one string to compare.
 *
 * The parts and not the calls. A call the model asked for is compared by the
 * other two halves: a call the recording never made has no fixture to answer it
 * and taints there, one the framework turned down taints as a denial, and a
 * call matched at `identity` tier is one the tool itself says is the same call,
 * so counting its incidental arguments as a difference here would undo what the
 * tier means.
 *
 * Every part already carries a hash, so nothing is hashed again. A step whose
 * model call failed has no assistant message and no entry, which reads as
 * different from a step that has one — and it is.
 */
function contentHash(node: MessageNode): string {
  return node.parts.map((part) => part.hash).join('\n')
}
