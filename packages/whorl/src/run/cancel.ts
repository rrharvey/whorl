/**
 * Stopping a run that is paused on a tool call.
 *
 * A run that is working stops when its `signal` aborts. A paused run has
 * nothing to abort: its process finished with it when it paused, and only its
 * log says it is still open. So stopping one is a write. The waiting call gets
 * an error result, and the run ends the way any other cancelled run does, with
 * `run.failed` and the code `cancelled`.
 */

import type { CommandContext, ConversationWriter } from '../conversation/index.js'
import type { DurableEvent, RunId, ToolCallId } from '../events/index.js'
import type { LogNotifier, StorageDriver, StreamId } from '../log/index.js'
import { inlineText } from './content.js'
import {
  TOOL_CALL_DENIED,
  TOOL_CALL_FAILED,
  TOOL_CALL_REQUESTED,
  TOOL_CALL_STARTED,
} from './events.js'
import { failRun } from './loop.js'
import { readStream } from './read.js'
import { reconcile } from './resume.js'
import { openRun } from './writer.js'

/** The code a stopped run and the call it waited on carry. */
const CANCELLED = 'cancelled'

/**
 * What stopping a paused run needs.
 *
 * @advanced
 */
export interface CancelPausedRunRequest {
  readonly driver: StorageDriver
  /** The writer the caller already holds for the run's conversation. */
  readonly conversation: ConversationWriter
  readonly runId: RunId
  /** Who is stopping it. The events it writes name this principal. */
  readonly context: CommandContext
  readonly notifier?: LogNotifier
  /** The clock, in milliseconds since the epoch. Defaults to `Date.now`. */
  readonly now?: () => number
}

/** The name the model called a tool by, from the call's `tool.call.requested`. */
function calledName(events: readonly DurableEvent[], toolCallId: ToolCallId): string {
  const payload: unknown = events.find(
    (event) => event.type === TOOL_CALL_REQUESTED && event.toolCallId === toolCallId,
  )?.payload
  const name =
    typeof payload === 'object' && payload !== null && 'name' in payload ? payload.name : undefined
  return typeof name === 'string' ? name : 'the tool'
}

/**
 * Ends a run that is paused on a client-side tool or on an approval. Answers
 * `true` when it did, and `false` when the run is not paused, which includes a
 * run that has already ended. To stop a run that is working, abort the
 * `signal` its turn was given.
 *
 * The waiting call gets a `tool` message that says the run was stopped, so the
 * conversation takes its next message like any other. When the user has moved
 * on to another branch, that message is left out and the run still ends.
 *
 * @advanced
 */
export async function cancelPausedRun(request: CancelPausedRunRequest): Promise<boolean> {
  const { conversation, runId } = request
  // The run may have paused in another process, whose messages this writer has
  // not read. Without them the closing message below would look out of place.
  await conversation.catchUp(request.driver)
  if (conversation.deleted) return false
  const stream: StreamId = { scope: 'run', ...conversation.scope, runId }
  const events = await readStream(request.driver, stream)
  const state = reconcile(runId, events)
  const { pausedToolCallId, pausedHead, pausedStepId } = state
  if (pausedToolCallId === undefined || pausedHead === undefined) return false

  const name = calledName(events, pausedToolCallId)
  const failure = {
    code: CANCELLED,
    message:
      state.pausedFor === 'approval'
        ? `the run was stopped before anyone approved ${name}, so it did not run`
        : `the run was stopped before ${name} was answered`,
  }
  const now = request.now ?? Date.now
  const parentRunId = events.find((event) => event.parentRunId !== undefined)?.parentRunId
  const run = await openRun(request.driver, conversation, request.context, {
    runId,
    now,
    ...(parentRunId === undefined ? {} : { parentRunId }),
    ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
  })
  try {
    // The message goes first. A crash or a lost writer between the two writes
    // then leaves a run that still reads as paused, so stopping it again
    // finishes the job. The other way round would leave a run that is neither
    // paused nor ended. A stale head means the user moved to another branch,
    // or an earlier try already wrote this message.
    await run.appendMessage(
      {
        role: 'tool',
        parts: [inlineText(`${failure.code}: ${failure.message}`, ['tool-io'])],
        toolCallId: pausedToolCallId,
        isError: true,
      },
      pausedHead,
      'system',
    )
    const refs = {
      ...(pausedStepId === undefined ? {} : { stepId: pausedStepId }),
      toolCallId: pausedToolCallId,
    }
    if (state.pausedFor === 'approval') {
      run.stage(TOOL_CALL_DENIED, failure, refs)
    } else {
      const started = events.findLast(
        (event) => event.type === TOOL_CALL_STARTED && event.toolCallId === pausedToolCallId,
      )
      const durationMs = started === undefined ? 0 : Math.max(0, now() - started.ts)
      run.stage(TOOL_CALL_FAILED, { name, ...failure, durationMs }, refs)
    }
    await failRun(run, state.lastStepIndex, CANCELLED, 'the run was stopped while it was paused')
  } finally {
    await run.close()
  }
  return true
}
