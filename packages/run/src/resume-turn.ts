/**
 * Resuming a run that suspended on a client-side tool.
 *
 * Symmetric with `runTurn` in one sense and not in another. Both share
 * `runSteps` for "assemble, send, append, loop" — that code must not drift
 * between a first call and a continued one. But nothing here retries a local
 * handler: a client-side call has none, so resolving it is submitting a
 * result, not re-executing anything.
 *
 * Order matters. Validation — is this run paused, on this call, still within
 * its timeout — happens before `openRun`, so a resume attempt that turns out
 * to be wrong (a stale toolCallId, an already-expired call) never bumps the
 * run stream's epoch. Only a resume that is actually going to proceed fences
 * a zombie.
 */

import type { DurableEvent, RunId, ToolCallId } from '@rrharvey/whorl-events'
import type { StreamId } from '@rrharvey/whorl-log'
import type { ToolResult } from '@rrharvey/whorl-tools'
import { inlineText } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  CONTEXT_ASSEMBLED,
  STEP_COMPLETED,
  TOOL_CALL_COMPLETED,
  TOOL_CALL_REQUESTED,
} from './events.js'
import { expireSuspension, expiryMessage, isExpired, measureSuspension } from './expire.js'
import {
  advance,
  CONVERSATION_DELETED,
  failRun,
  runSteps,
  type TurnFailed,
  type TurnRequest,
  type TurnResult,
} from './loop.js'
import { NO_TOOLS } from '@rrharvey/whorl-tools'
import { resolveConfig, type PolicyRecipe, type PriorStatements } from './policy.js'
import { readStream } from './read.js'
import { bodyPart } from './meter.js'
import { reconcile } from './resume.js'
import { openRun, type StageRefs } from './writer.js'

/**
 * Everything `runTurn` takes, minus the two fields resuming makes required or
 * meaningless: `runId` (there is no "mint one" case here) and `eval` (what the
 * run is an eval of was written down when it started, and `run.started` is not
 * written again).
 *
 * `fulfiller` does carry over, and has to: a resumed run takes more steps, and
 * a tool call on one of those steps is answered the same way as a call on any
 * other step.
 */
export interface ResumeTurnRequest extends Omit<TurnRequest, 'runId' | 'eval'> {
  /** The run to resume. */
  readonly runId: RunId
  /** The suspended call this result answers. */
  readonly toolCallId: ToolCallId
  /**
   * What the client got back. `isError` covers a refusal — that is a completion, not a failure.
   * A `detail` the host sets is kept on `tool.call.completed`. The HTTP host
   * copies only `content` and `isError` from a request, so a client cannot write one.
   */
  readonly result: ToolResult
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Refolds `prior` from a run's own `context.assembled` events — purely from
 * the log, the way resume rebuilds everything else here.
 *
 * Shares `advance` with the live loop rather than a second copy: two
 * definitions of "which fields are restated and how a pointer is built" is
 * exactly the drift the log is supposed to make impossible.
 */
function priorFrom(events: readonly DurableEvent[]): PriorStatements {
  let prior: PriorStatements = {}
  for (const event of events) {
    if (event.type !== CONTEXT_ASSEMBLED) continue
    if (!isRecord(event.payload) || typeof event.payload['stepIndex'] !== 'number') continue
    // Our own writer produced this payload; `advance` only reads the two
    // restated fields it names and does nothing when either is absent.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = event.payload as unknown as PolicyRecipe
    prior = advance(prior, recipe, event.seq, event.payload['stepIndex'])
  }
  return prior
}

/**
 * The name of every tool call the run asked for, in the order its
 * `tool.call.requested` events were written.
 *
 * This is what the live loop hands a step-settings function as `toolCalls`.
 * The live loop counts a call at the moment it stages that same event, so a
 * resumed run asks the function with the list the live run would have used.
 */
function toolCallsFrom(events: readonly DurableEvent[]): readonly string[] {
  const names: string[] = []
  for (const event of events) {
    if (event.type !== TOOL_CALL_REQUESTED) continue
    if (!isRecord(event.payload) || typeof event.payload['name'] !== 'string') continue
    names.push(event.payload['name'])
  }
  return names
}

/**
 * Submits a client's result for a suspended call and, if the run has more to
 * do, continues it — the same step loop `runTurn` runs, picked up mid-run.
 */
export async function resumeTurn(request: ResumeTurnRequest): Promise<TurnResult> {
  const policy = request.policy ?? DEFAULT_POLICY
  const registry = request.tools ?? NO_TOOLS
  const config = resolveConfig({
    ...request.assembly,
    tools: request.assembly.tools ?? registry.declarations,
  })
  const now = request.now ?? Date.now

  const fail = (code: string, message: string): TurnFailed => ({
    ok: false,
    runId: request.runId,
    code,
    message,
  })

  // Everything else this function validates comes off the run stream, which
  // says nothing about whether the conversation still exists. So this check has
  // to be its own, and it comes first: a resume that proceeded would open the
  // run stream again and write to a conversation that is on its way out.
  if (request.conversation.deleted) {
    return fail(CONVERSATION_DELETED, 'the conversation was deleted')
  }

  const stream: StreamId & { readonly runId: RunId } = {
    scope: 'run',
    tenantId: request.conversation.scope.tenantId,
    conversationId: request.conversation.scope.conversationId,
    runId: request.runId,
  }
  const events = await readStream(request.driver, stream)
  const state = reconcile(request.runId, events)

  if (state.pausedToolCallId === undefined || state.pausedHead === undefined) {
    return fail('not-paused', `run ${request.runId} is not suspended on any call`)
  }
  if (state.pausedToolCallId !== request.toolCallId) {
    return fail(
      'wrong-call',
      `run ${request.runId} is suspended on ${state.pausedToolCallId}, not ${request.toolCallId}`,
    )
  }

  const dangling = state.dangling.find((call) => call.toolCallId === request.toolCallId)
  if (dangling === undefined) {
    return fail('not-paused', `no readable intent record for ${request.toolCallId}`)
  }

  // Measured through the same function a sweep uses, so a call cannot be
  // within its deadline to one and past it to the other.
  const wait = measureSuspension(
    request.runId,
    events,
    config.tools,
    config.defaultSuspensionTimeoutMs,
    now,
  )
  if (wait === undefined) {
    return fail('not-paused', `no readable intent record for ${request.toolCallId}`)
  }
  const waitedMs = wait.waitedMs

  if (isExpired(wait)) {
    await expireSuspension({
      driver: request.driver,
      conversation: request.conversation,
      expired: wait,
      context: request.context,
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
    })
    return fail('expired', expiryMessage(wait))
  }

  // Validated. From here, resuming fences a zombie the way any resumed writer
  // does — a fresh epoch on the run stream, so a stalled process that wakes
  // up later fails its next write instead of racing this one.
  const run = await openRun(request.driver, request.conversation, request.context, {
    runId: request.runId,
    now,
    ...(request.sink === undefined ? {} : { sink: request.sink }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })

  try {
    await run.recordStatus('running')
    const refs: StageRefs = {
      ...(state.pausedStepId === undefined ? {} : { stepId: state.pausedStepId }),
      toolCallId: request.toolCallId,
    }
    const isError = request.result.isError ?? false
    // A host that resumes with a result of its own may give it a detail. It goes
    // on the completion and never into the `tool` node below, which is built
    // from `content` alone. Written after the client already answered, so a
    // blob that fails puts it inline.
    const { detail } = request.result
    const detailPart =
      detail === undefined
        ? undefined
        : await bodyPart(
            {
              driver: request.driver,
              scope: request.conversation.scope,
              ...(request.blobStatementsOver === undefined
                ? {}
                : { blobBodiesOver: request.blobStatementsOver }),
            },
            detail,
            { onBlobFailure: 'inline' },
          )
    run.stage(
      TOOL_CALL_COMPLETED,
      {
        name: dangling.name,
        result: inlineText(request.result.content, ['tool-io']),
        isError,
        durationMs: waitedMs,
        fulfilledBy: { kind: 'client' },
        ...(detailPart === undefined ? {} : { detail: detailPart }),
      },
      refs,
    )

    const appended = await run.appendMessage(
      {
        role: 'tool',
        parts: [inlineText(request.result.content, ['tool-io'])],
        toolCallId: request.toolCallId,
        ...(isError ? { isError: true } : {}),
      },
      state.pausedHead,
    )
    if (!appended.ok) {
      // The user forked while the run was suspended, so the arriving result
      // now belongs to an abandoned branch. This gets the same stale-head
      // rejection as any other command that tries to touch the head. A
      // conversation deleted in the same window is the other way to get here,
      // and it says so rather than blaming a fork nobody made.
      return await failRun(
        run,
        state.lastStepIndex,
        appended.reason === 'deleted' ? CONVERSATION_DELETED : 'stale-head',
        appended.reason === 'deleted'
          ? 'the conversation was deleted while the run was suspended'
          : 'the head moved while the run was suspended',
      )
    }

    run.stage(STEP_COMPLETED, { stepIndex: state.lastStepIndex }, refs)

    return await runSteps(run, request, config, policy, registry, now, {
      stepIndex: state.lastStepIndex + 1,
      prior: priorFrom(events),
      head: appended.head,
      seq: appended.seq,
      toolCalls: toolCallsFrom(events),
    })
  } finally {
    await run.close()
  }
}
