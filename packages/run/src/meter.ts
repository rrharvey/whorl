/**
 * The meter a tool handler records its own spend through.
 *
 * A tool can spend money the run never sees: a scorer that calls a model, an
 * embedding lookup, a paid search API. `ToolContext.meter` is how that spend
 * reaches the log, in two shapes.
 *
 * **A model call becomes a step of a sub-run.** The first call a handler makes
 * opens a run of its own, with `parentRunId` set to the run that called the
 * tool and the call's `toolCallId` on its `run.started` envelope. Each model
 * call is then one step on that sub-run: `step.started`,
 * `model.request.started`, `model.response.completed` or `.failed`, and
 * `step.completed` or `.failed`. That is the shape a compaction's summary
 * already has, so the metrics projection meters it with no new rules, and a
 * run's total picks it up by following `parentRunId` the same way.
 *
 * **The request body is on `model.request.started`.** A compaction's summary
 * writes `context.assembled`, which can rebuild what was sent from the
 * conversation. A tool's call has no conversation to rebuild from, so the meter
 * records the body the tool handed it, and it does so before `send` runs. A
 * tool cannot make a metered call without leaving that record, because the body
 * is a required field of the request.
 *
 * The sub-run appends nothing to the conversation. A compaction's sub-run
 * writes a summary into the tree because the summary is conversation content.
 * A scorer's verdict is the tool's business, and it reaches the conversation
 * only through the tool's own result.
 *
 * **Any other spend rides on the tool call's outcome event.** `spend` adds up a
 * quantity per meter name, and the loop writes the totals onto
 * `tool.call.completed` or `tool.call.failed`. There is no separate event,
 * because the outcome event already closes the span the spend happened in, and
 * one quantity per name keeps that payload as small as the number of names.
 *
 * Calls run one at a time. The metrics projection pairs a request with its
 * response by holding one open request per stream, as the loop itself makes
 * one model call per step, so two calls in flight on one sub-run would be
 * paired wrongly. A tool that starts two at once gets them run in turn.
 */

import type { CommandContext, ConversationWriter } from '@rrharvey/whorl-conversation'
import { stepId as toStepId, ulid, type RunId, type ToolCallId } from '@rrharvey/whorl-events'
import type { LogNotifier, StorageDriver } from '@rrharvey/whorl-log'
import {
  ToolError,
  type ToolMeter,
  type ToolModelReply,
  type ToolModelRequest,
} from '@rrharvey/whorl-tools'
import { inlineText } from './content.js'
import {
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  type Failure,
  type MeteredSpend,
} from './events.js'
import type { ModelUsage } from './model.js'
import { openRun, type RunWriter, type StageRefs } from './writer.js'

export interface ToolMeterOptions {
  readonly driver: StorageDriver
  /** Borrowed, never opened here. Opening a second handle would take over the writer slot. */
  readonly conversation: ConversationWriter
  /** `causedBy` is the parent run's `tool.call.started`, so the sub-run's chain starts at the call. */
  readonly context: CommandContext
  /** The run that called the tool. */
  readonly parentRunId: RunId
  /** The call that is spending. Stamped on the sub-run's `run.started` envelope. */
  readonly toolCallId: ToolCallId
  readonly now?: () => number
  readonly notifier?: LogNotifier
  readonly signal?: AbortSignal
}

/** One handler's meter, plus what the loop needs from it once the handler is done. */
export interface ToolMeterSession {
  /** What the handler is given. */
  readonly meter: ToolMeter
  /** The `spend` totals, one entry per meter name in the order each name first appeared. */
  spent(): readonly MeteredSpend[]
  /**
   * Ends the sub-run, if the handler opened one, and stops the meter taking
   * more. Waits for any model call still running.
   *
   * `failure` is what the handler threw, when it threw. The sub-run then ends
   * in `run.failed` with the same code, because the work it was part of failed.
   */
  finish(failure?: Failure): Promise<void>
}

/** The code a model call made through a closed meter is refused with. */
export const METER_CLOSED = 'meter-closed'

/**
 * Builds the meter for one tool call. Nothing is written until the handler
 * makes its first model call, so a handler that makes none opens no stream.
 */
export function openToolMeter(options: ToolMeterOptions): ToolMeterSession {
  const spent = new Map<string, number>()
  let run: RunWriter | undefined
  let stepCount = 0
  let closed = false
  // The tail of the calls queued so far. Each call waits on the one before it.
  let queue: Promise<unknown> = Promise.resolve()

  async function subRun(): Promise<RunWriter> {
    if (run !== undefined) return run
    run = await openRun(options.driver, options.conversation, options.context, {
      parentRunId: options.parentRunId,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
    })
    run.stage(RUN_STARTED, { runKind: 'conversation' }, { toolCallId: options.toolCallId })
    return run
  }

  async function call<T>(
    request: ToolModelRequest,
    send: (signal: AbortSignal | undefined) => Promise<ToolModelReply<T>>,
  ): Promise<T> {
    const writer = await subRun()
    const refs: StageRefs = { stepId: toStepId(`step_${ulid()}`) }
    const stepIndex = stepCount
    stepCount += 1
    writer.stage(STEP_STARTED, { stepIndex }, refs)
    // Tagged here and never by the tool, so every request body lands with the
    // same tag whatever the tool remembered to do.
    const sent = inlineText(request.body, ['internal'], 'application/json')
    const started = writer.stage(
      MODEL_REQUEST_STARTED,
      {
        providerId: request.providerId,
        model: request.model,
        renderedBytes: sent.bytes,
        request: sent,
      },
      refs,
    )
    // On disk before the call goes out, as the loop does for its own requests.
    // A process that dies mid-call then leaves a request recovery can close and
    // the metrics projection can count. A flush that fails throws here, and
    // the call is never made.
    await writer.flushThrough(started.seq)

    let reply: ToolModelReply<T>
    try {
      reply = await send(options.signal)
    } catch (error) {
      const failure: Failure = {
        code: error instanceof ToolError ? error.code : 'model-call-failed',
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof ToolError ? { retriable: error.retriable } : {}),
      }
      // No parts and no deltas: the tool's call streams nothing to the run's
      // sink, so nothing reached a screen that this record would have to repeat.
      writer.stage(MODEL_RESPONSE_FAILED, { ...failure, parts: [], deltaCount: 0 }, refs)
      const failed = writer.stage(STEP_FAILED, { ...failure, stepIndex }, refs)
      await writer.flushThrough(failed.seq)
      throw error
    }

    // Assigned to the run's own type, so the copy in the tools package cannot
    // drift from it without this line failing to compile.
    const usage: ModelUsage = reply.usage
    writer.stage(
      MODEL_RESPONSE_COMPLETED,
      {
        stopReason: reply.stopReason ?? 'end',
        usage,
        deltaCount: 0,
        ...(reply.firstTokenAt === undefined ? {} : { firstTokenAt: reply.firstTokenAt }),
        ...(reply.lastTokenAt === undefined ? {} : { lastTokenAt: reply.lastTokenAt }),
      },
      refs,
    )
    // Flushed again at the end of the step, so the usage is on disk by the time
    // the tool has the answer to act on.
    const done = writer.stage(STEP_COMPLETED, { stepIndex }, refs)
    await writer.flushThrough(done.seq)
    return reply.value
  }

  const meter: ToolMeter = {
    model<T>(
      request: ToolModelRequest,
      send: (signal: AbortSignal | undefined) => Promise<ToolModelReply<T>>,
    ): Promise<T> {
      if (closed) {
        return Promise.reject(
          new ToolError(METER_CLOSED, 'the tool call this meter belongs to has already ended'),
        )
      }
      // Checked before the request goes out. A deleted conversation takes no
      // more streams, so a call made now would be spend nothing could record.
      if (options.conversation.deleted) {
        return Promise.reject(
          new ToolError('conversation-deleted', 'the conversation was deleted while a tool ran'),
        )
      }
      const result = queue.then(() => call(request, send))
      // The queue only orders calls. A failed call is the tool's to handle,
      // and must not fail every call queued behind it.
      queue = result.catch(() => undefined)
      return result
    },

    spend(name: string, quantity: number): void {
      if (closed) throw new ToolError(METER_CLOSED, 'the tool call this meter belongs to has ended')
      if (name === '') throw new TypeError('a meter name must not be empty')
      if (!Number.isFinite(quantity) || quantity < 0) {
        throw new TypeError(`spend on ${name} must be a finite quantity of zero or more`)
      }
      spent.set(name, (spent.get(name) ?? 0) + quantity)
    },
  }

  return {
    meter,
    spent: () => [...spent].map(([name, quantity]) => ({ meter: name, quantity })),
    async finish(failure?: Failure): Promise<void> {
      closed = true
      await queue
      if (run === undefined) return
      const writer = run
      try {
        const ended =
          failure === undefined
            ? writer.stage(RUN_COMPLETED, { stepCount })
            : writer.stage(RUN_FAILED, failure)
        await writer.flushThrough(ended.seq)
      } finally {
        await writer.close()
      }
    },
  }
}
