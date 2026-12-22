/**
 * The fold: a run's events in, one row per scorer out.
 *
 * Four things decide the shape of this file.
 *
 * **A score is a summary of a whole run, so it is written at the end of one.**
 * The trigger is `run.completed`, `run.failed`, or `run.cancelled`. `run.paused`
 * is not one of those — a suspended run is still going — and a run that never
 * reaches a terminal event is never scored. That is correct and it will look
 * like a bug one day, so: a run whose process died holds no score, because
 * nothing knows what it would have done next.
 *
 * **A summary cannot be built from half a stream, so this fold rewinds.** It
 * starts at seq 1 rather than at its checkpoint, and the projection machinery
 * drops whatever the replayed part produces, since those positions were already
 * covered. The one exception is a run whose checkpoint already sits on a
 * terminal event: nothing follows one on a run stream, so there is nothing left
 * to read and the fold sits inert. Without that check, following an old
 * conversation would re-read every run it ever had on every restart.
 *
 * That check reads the checkpoint as "this reader has seen the whole run", which
 * is not the same claim as "this run has been scored". A scorer added to the set
 * later, or one that declined the first time and would not now, gets nothing:
 * the reader has already passed the ending it would have scored at. Scoring a
 * run again means a new reader name, whether what changed is a scorer's version
 * or the set of them.
 *
 * **A scorer that throws is host code failing, not an unreadable record.**
 * Letting it out would stop the stream, and a stopped reader holds the deletion
 * watermark for as long as the process lives. So a throw becomes a row that
 * says the scorer failed. A missing score and a zero score must not look the
 * same to a report.
 *
 * **A scorer may read tool content, and then the ending has to wait.** The fold
 * keeps the content parts of the tools some scorer declared, and only those. A
 * blob is read at the terminal event, once the run is known to be worth scoring,
 * and only for a scorer whose policy reveals it. A set of scorers that declares
 * nothing never waits and never touches a blob.
 */

import { type DurableEvent, type ToolCallId } from '../events/index.js'
import { decodeEvent } from '../events/codec.js'
import type { StreamId } from '../log/index.js'
import type { AsyncStreamFold, StreamStart } from '../log/projection.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_CANCELLED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_PAUSED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  type ContextAssembledPayload,
  type EvalProvenance,
  type Failure,
  type ModelResponseCompletedPayload,
  type ModelResponseFailedPayload,
  type NormalizedUsage,
  type RunCancelledPayload,
  type RunCompletedPayload,
  type RunKind,
  type RunStartedPayload,
  type StopReason,
  type ToolCallCompletedPayload,
  type ToolCallFailedPayload,
  type ToolCallRequestedPayload,
} from '../run/index.js'
import { SUMMARY_VERSION, type ScoreRecord } from './record.js'
import {
  readsToolContent,
  type AnyScorer,
  type RecipeSummary,
  type RunSummary,
  type ToolCallContent,
  type ToolCallSummary,
} from './scorer.js'
import { createBlobReader, resolveToolCalls, type HeldToolCall } from './tool-content.js'

const TERMINAL = new Set<string>([RUN_COMPLETED, RUN_FAILED, RUN_CANCELLED])

/**
 * The reader name and the scorers the scoring fold runs on each finished run.
 *
 * @internal
 */
export interface ScoringFoldOptions {
  readonly reader: string
  readonly scorers: readonly AnyScorer[]
}

/** Everything the fold carries between events, all of it re-derivable by reading again. */
interface Trajectory {
  runKind: RunKind
  eval?: EvalProvenance
  startedAt?: number
  steps: number
  failedSteps: number
  modelCalls: number
  failedModelCalls: number
  pauses: number
  deviations: number
  usageReported: boolean
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  stopReasons: StopReason[]
  toolCalls: ToolCallSummary[]
  /** Names off `tool.call.requested`, since a denial's payload carries none. */
  names: Map<ToolCallId, string>
  /** Calls to the tools some scorer declared, in request order. Empty when none did. */
  held: Map<ToolCallId, HeldToolCall>
  recipe?: RecipeSummary
}

/** What one stream's fold reads from, set once when the fold opens. */
interface FoldContext {
  readonly stream: Extract<StreamId, { scope: 'run' }>
  readonly start: StreamStart
  readonly options: ScoringFoldOptions
  /** Every tool some scorer declared. Content for any other tool is never held. */
  readonly declaredTools: ReadonlySet<string>
}

function empty(): Trajectory {
  return {
    // The default matters: a run whose `run.started` fell outside the read
    // window is still a conversation run until something says otherwise.
    runKind: 'conversation',
    steps: 0,
    failedSteps: 0,
    modelCalls: 0,
    failedModelCalls: 0,
    pauses: 0,
    deviations: 0,
    usageReported: false,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    stopReasons: [],
    toolCalls: [],
    names: new Map(),
    held: new Map(),
  }
}

/**
 * Builds the fold for one stream.
 *
 * Conversation streams get an inert one. A score is about a run, and the
 * conversation stream holds no run — it is followed anyway, because the
 * projection follows every stream under a conversation and a checkpoint that
 * never advances would hold a deletion forever.
 *
 * @internal
 */
export async function createScoringFold(
  start: StreamStart,
  options: ScoringFoldOptions,
): Promise<AsyncStreamFold<ScoreRecord>> {
  if (start.stream.scope !== 'run') return { fold: () => [] }
  const stream = start.stream

  if (await alreadyRead(start)) return { fold: () => [] }

  const state = empty()
  const context: FoldContext = {
    stream,
    start,
    options,
    declaredTools: new Set(
      options.scorers.filter(readsToolContent).flatMap((scorer) => scorer.toolContent.tools),
    ),
  }
  return {
    fromSeq: 1,
    fold: (event) => foldEvent(event, state, context),
  }
}

/**
 * True when the record this reader stopped on is a terminal event.
 *
 * One read of one record. Nothing is ever appended to a run stream after its
 * run ends, so a checkpoint sitting on a terminal event means this reader has
 * folded the whole run, and re-reading it can only produce rows the store
 * already holds — for the scorers it held at the time. See the header for what
 * that does not cover.
 *
 * A record that will not decode answers false, which costs a re-read and never
 * costs a score.
 */
async function alreadyRead(start: StreamStart): Promise<boolean> {
  if (start.checkpointSeq === 0) return false
  const [record] = await start.driver.read(start.stream, start.checkpointSeq, 1)
  if (record === undefined || start.signal.aborted) return false
  const decoded = decodeEvent(record.bytes)
  return decoded.ok && TERMINAL.has(decoded.value.type)
}

function foldEvent(
  event: DurableEvent,
  state: Trajectory,
  context: FoldContext,
): readonly ScoreRecord[] | Promise<readonly ScoreRecord[]> {
  const { stream } = context
  switch (event.type) {
    case RUN_STARTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunStartedPayload
      state.startedAt = event.ts
      state.runKind = payload.runKind
      if (payload.eval !== undefined) state.eval = payload.eval
      return []
    }

    case STEP_COMPLETED:
      state.steps += 1
      return []

    case STEP_FAILED:
      state.steps += 1
      state.failedSteps += 1
      return []

    case RUN_PAUSED:
      state.pauses += 1
      return []

    case CONTEXT_ASSEMBLED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ContextAssembledPayload
      state.deviations += payload.deviations.length
      state.recipe = recipeOf(payload)
      return []
    }

    case MODEL_RESPONSE_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelResponseCompletedPayload
      state.modelCalls += 1
      state.stopReasons.push(payload.stopReason)
      addUsage(state, payload.usage?.normalized)
      return []
    }

    case MODEL_RESPONSE_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ModelResponseFailedPayload
      state.modelCalls += 1
      state.failedModelCalls += 1
      addUsage(state, payload.usage?.normalized)
      return []
    }

    case TOOL_CALL_REQUESTED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallRequestedPayload
      const id = event.toolCallId
      if (id !== undefined) {
        state.names.set(id, payload.name)
        if (context.declaredTools.has(payload.name)) {
          state.held.set(id, {
            toolCallId: id,
            name: payload.name,
            outcome: 'unfinished',
            arguments: payload.arguments,
          })
        }
      }
      return []
    }

    case TOOL_CALL_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallCompletedPayload
      const fixture = payload.fulfilledBy.fixture
      state.toolCalls.push({
        ...call(event, state, payload.name),
        outcome: 'completed',
        isError: payload.isError,
        durationMs: payload.durationMs,
        fulfilledBy: payload.fulfilledBy.kind,
        ...(fixture === undefined ? {} : { matchTier: fixture.matchTier }),
      })
      const held = holdClosed(event, state, context, payload.name, 'completed')
      if (held !== undefined) {
        held.isError = payload.isError
        held.result = payload.result
      }
      return []
    }

    case TOOL_CALL_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as ToolCallFailedPayload
      state.toolCalls.push({
        ...call(event, state, payload.name),
        outcome: 'failed',
        durationMs: payload.durationMs,
        failureCode: payload.code,
      })
      holdClosed(event, state, context, payload.name, 'failed')
      return []
    }

    case TOOL_CALL_DENIED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as Failure
      state.toolCalls.push({
        ...call(event, state, undefined),
        outcome: 'denied',
        failureCode: payload.code,
      })
      holdClosed(event, state, context, undefined, 'denied')
      return []
    }

    case RUN_COMPLETED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunCompletedPayload
      return score(
        {
          ...summary(event, state, stream, 'completed'),
          statedStepCount: payload.stepCount,
          ...(payload.endedBy === undefined ? {} : { endedBy: payload.endedBy }),
        },
        event,
        state,
        context,
      )
    }

    case RUN_FAILED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as Failure
      return score(
        { ...summary(event, state, stream, 'failed'), failureCode: payload.code },
        event,
        state,
        context,
      )
    }

    case RUN_CANCELLED: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const payload = event.payload as RunCancelledPayload
      // A cancellation's partial spend is on the event itself, since the
      // response that was in flight never completed to carry it.
      addUsage(state, payload.usage?.normalized)
      return score(summary(event, state, stream, 'cancelled'), event, state, context)
    }

    default:
      return []
  }
}

/**
 * The fields every tool row shares.
 *
 * A denial's payload carries no name, so it falls back to the request that
 * asked for the call — which always came first on this stream, and is missing
 * only when it fell outside the read window.
 */
function call(
  event: DurableEvent,
  state: Trajectory,
  name: string | undefined,
): Pick<ToolCallSummary, 'toolCallId' | 'name'> {
  const id = event.toolCallId
  if (id === undefined) {
    throw new Error(`a ${event.type} arrived with no toolCallId on its envelope`)
  }
  const resolved = name ?? state.names.get(id)
  return { toolCallId: id, ...(resolved === undefined ? {} : { name: resolved }) }
}

/**
 * Marks a held call closed, and starts holding one whose request fell outside
 * the read window, since a completion names its tool. A denial names none, so a
 * denied call with no request on the stream cannot be matched to a declaration.
 */
function holdClosed(
  event: DurableEvent,
  state: Trajectory,
  context: FoldContext,
  name: string | undefined,
  outcome: HeldToolCall['outcome'],
): HeldToolCall | undefined {
  const id = event.toolCallId
  if (id === undefined) return undefined
  let held = state.held.get(id)
  if (held === undefined && name !== undefined && context.declaredTools.has(name)) {
    held = { toolCallId: id, name, outcome }
    state.held.set(id, held)
  }
  if (held !== undefined) held.outcome = outcome
  return held
}

function addUsage(state: Trajectory, usage: NormalizedUsage | undefined): void {
  if (usage === undefined) return
  state.usageReported = true
  state.inputTokens += usage.inputTokens
  state.outputTokens += usage.outputTokens
  state.cacheReadTokens += usage.cacheReadTokens ?? 0
  state.cacheWriteTokens += usage.cacheWriteTokens ?? 0
}

/** Every recipe field read by name. A spread here would put the system prompt in a score store. */
function recipeOf(payload: ContextAssembledPayload): RecipeSummary {
  return {
    model: payload.model,
    providerId: payload.providerId,
    modelSettings: payload.modelSettings,
    ...(payload.toolChoice === undefined ? {} : { toolChoice: payload.toolChoice }),
    restatementSteps: payload.restatementSteps,
    // Absent stays absent, same as the renderer versions below.
    ...(payload.proposalHookVersions === undefined
      ? {}
      : { proposalHookVersions: payload.proposalHookVersions }),
    assemblyPolicyId: payload.assemblyPolicyId,
    assemblyPolicyVersion: payload.assemblyPolicyVersion,
    ...(payload.systemPromptVersion === undefined
      ? {}
      : { systemPromptVersion: payload.systemPromptVersion }),
    // The hash is on the record whether the step stated the text or pointed back at it.
    ...(payload.systemPrompt === undefined ? {} : { systemPromptHash: payload.systemPrompt.hash }),
    reducerVersion: payload.reducerVersion,
    rendererVersion: payload.rendererVersion,
    budgetEstimatorVersion: payload.budgetEstimatorVersion,
    placementPolicy: payload.placementPolicy,
    ...(payload.slotBlockPosition === undefined
      ? {}
      : { slotBlockPosition: payload.slotBlockPosition }),
    ...(payload.dataNotice === undefined ? {} : { dataNotice: payload.dataNotice }),
    toolSchemaVersions: payload.toolSchemaVersions,
    resolverVersions: payload.resolverVersions,
    // Absent stays absent. A record that named no renderers and a record
    // written before the field existed are different facts, and neither of them
    // is an empty list this fold made up.
    ...(payload.memberRendererVersions === undefined
      ? {}
      : { memberRendererVersions: payload.memberRendererVersions }),
    slotOrderingVersions: payload.slotOrderingVersions,
    includeDate: payload.includeDate,
    includeInterrupted: payload.includeInterrupted,
    ...(payload.rngSeed === undefined ? {} : { rngSeed: payload.rngSeed }),
    ...(payload.cacheBreakpoint === undefined ? {} : { cacheBreakpoint: payload.cacheBreakpoint }),
    contextIntegrity: payload.contextIntegrity,
  }
}

function summary(
  event: DurableEvent,
  state: Trajectory,
  stream: Extract<StreamId, { scope: 'run' }>,
  outcome: RunSummary['outcome'],
): RunSummary {
  const startedAt = state.startedAt
  return {
    // The stream names the run it belongs to, so these three need nothing from
    // the envelope and cannot come out undefined.
    tenantId: stream.tenantId,
    conversationId: stream.conversationId,
    runId: stream.runId,
    ...(event.parentRunId === undefined ? {} : { parentRunId: event.parentRunId }),
    traceId: event.traceId,
    principal: event.principal,
    runKind: state.runKind,
    outcome,
    ...(startedAt === undefined ? {} : { startedAt, durationMs: event.ts - startedAt }),
    endedAt: event.ts,
    steps: state.steps,
    failedSteps: state.failedSteps,
    modelCalls: state.modelCalls,
    failedModelCalls: state.failedModelCalls,
    pauses: state.pauses,
    stopReasons: state.stopReasons,
    usage: {
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      cacheReadTokens: state.cacheReadTokens,
      cacheWriteTokens: state.cacheWriteTokens,
    },
    usageReported: state.usageReported,
    toolCalls: state.toolCalls,
    deviations: state.deviations,
    ...(state.recipe === undefined ? {} : { recipe: state.recipe }),
  }
}

/**
 * Runs every scorer over the summary, and turns a throw into a row. Only a set
 * with a scorer that reads tool content waits for anything.
 */
function score(
  run: RunSummary,
  event: DurableEvent,
  state: Trajectory,
  context: FoldContext,
): readonly ScoreRecord[] | Promise<readonly ScoreRecord[]> {
  const { scorers } = context.options
  if (!scorers.some(readsToolContent)) {
    return scorers.flatMap((scorer) => rowFor(scorer, undefined, run, event, state, context))
  }
  return scoreWithContent(run, event, state, context)
}

async function scoreWithContent(
  run: RunSummary,
  event: DurableEvent,
  state: Trajectory,
  context: FoldContext,
): Promise<readonly ScoreRecord[]> {
  const { start, stream, options } = context
  const readBlob = createBlobReader(
    start.driver,
    { tenantId: stream.tenantId, conversationId: stream.conversationId },
    start.signal,
  )
  const held = [...state.held.values()]
  // Resolved in full before any scorer runs, so a scorer stays a pure function
  // and the rows come out in the order the scorers were given.
  const contents = await Promise.all(
    options.scorers.map((scorer) =>
      readsToolContent(scorer)
        ? resolveToolCalls(held, scorer.toolContent, readBlob)
        : Promise.resolve(undefined),
    ),
  )
  return options.scorers.flatMap((scorer, index) =>
    rowFor(scorer, contents[index], run, event, state, context),
  )
}

/** One scorer's row, or nothing when it declined. */
function rowFor(
  scorer: AnyScorer,
  toolCalls: readonly ToolCallContent[] | undefined,
  run: RunSummary,
  event: DurableEvent,
  state: Trajectory,
  context: FoldContext,
): readonly ScoreRecord[] {
  let outcome: ScoreRecord['outcome']
  try {
    const result = readsToolContent(scorer) ? scorer.score(run, toolCalls ?? []) : scorer.score(run)
    // Nothing to say about this run. No row, rather than a zero that a mean
    // would happily average in.
    if (result === undefined) return []
    outcome = {
      state: 'scored',
      value: result.value,
      ...(result.passed === undefined ? {} : { passed: result.passed }),
    }
  } catch (error) {
    outcome = { state: 'failed', message: failureMessage(scorer, error) }
  }
  return [row(run, event, state, context.options.reader, scorer, outcome)]
}

/**
 * What a throw leaves on the row.
 *
 * A scorer that read tool content keeps the error's type and loses its message.
 * A message can quote what the scorer was reading, and `JSON.parse` does, while
 * a row is meant to hold a verdict and never the content behind it.
 */
function failureMessage(scorer: AnyScorer, error: unknown): string {
  if (readsToolContent(scorer)) {
    return `${error instanceof Error ? error.name : 'a non-error value'} thrown while reading tool content`
  }
  return error instanceof Error ? error.message : String(error)
}

function row(
  run: RunSummary,
  event: DurableEvent,
  state: Trajectory,
  reader: string,
  scorer: AnyScorer,
  outcome: ScoreRecord['outcome'],
): ScoreRecord {
  return {
    id: recordId(event.id, scorer),
    reader,
    scorerId: scorer.id,
    scorerVersion: scorer.version,
    summaryVersion: SUMMARY_VERSION,
    sourceEventId: event.id,
    seq: event.seq,
    ts: event.ts,
    tenantId: run.tenantId,
    conversationId: run.conversationId,
    traceId: run.traceId,
    runId: run.runId,
    ...(run.parentRunId === undefined ? {} : { parentRunId: run.parentRunId }),
    principal: run.principal,
    runKind: run.runKind,
    ...(state.eval === undefined ? {} : evalFields(state.eval)),
    outcome,
  }
}

/**
 * What the run said it was an eval of, with every field the block did not carry
 * left out rather than written as `undefined`.
 *
 * Absent and present-but-undefined are different things to a store that keeps
 * records as objects, and the same thing to one that writes them as JSON. A row
 * that came back differently depending on which store held it would be one more
 * thing every reader has to know.
 */
function evalFields(
  provenance: EvalProvenance,
): Pick<
  ScoreRecord,
  'caseRef' | 'experimentRef' | 'variantId' | 'trialIndex' | 'sourceRunId' | 'sourceConversationId'
> {
  return {
    ...(provenance.sourceCaseRef === undefined ? {} : { caseRef: provenance.sourceCaseRef }),
    ...(provenance.experimentRef === undefined ? {} : { experimentRef: provenance.experimentRef }),
    ...(provenance.variantId === undefined ? {} : { variantId: provenance.variantId }),
    ...(provenance.trialIndex === undefined ? {} : { trialIndex: provenance.trialIndex }),
    // The two travel together: a block naming a recorded run always names the
    // conversation it is read from, since a run stream is addressed by both.
    ...(provenance.sourceRunId === undefined
      ? {}
      : {
          sourceRunId: provenance.sourceRunId,
          sourceConversationId: provenance.sourceConversationId,
        }),
  }
}

/**
 * Length-prefixed, like `streamKey`, so no scorer id can be built to collide with another.
 *
 * @advanced
 */
export function recordId(sourceEventId: string, scorer: Pick<AnyScorer, 'id' | 'version'>): string {
  return `${sourceEventId.length}:${sourceEventId}/${scorer.id.length}:${scorer.id}@${scorer.version}`
}
