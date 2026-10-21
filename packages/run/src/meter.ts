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
 * **The response body is on `model.response.completed`.** A loop step's answer
 * is the message it appends, but a tool's call appends nothing, so the meter
 * records the body `send` returned beside the usage. A call that failed in
 * `send` has no body to keep, and records none.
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
import {
  stepId as toStepId,
  ulid,
  type InlineContent,
  type RefContent,
  type RunId,
  type ToolCallId,
} from '@rrharvey/whorl-events'
import {
  StreamDestroyedError,
  type ConversationScope,
  type LogNotifier,
  type StorageDriver,
} from '@rrharvey/whorl-log'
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
import { openRun, type CallRun, type StageRefs } from './writer.js'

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
  /**
   * Keep a request or response body in the conversation's blob store when it is
   * longer than this many bytes, and write a reference to it on the event. Unset
   * means the body always rides in the event. It is the loop's
   * `blobStatementsOver`.
   */
  readonly blobBodiesOver?: number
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
 * Where a meter's model calls are written. The tool meter writes them to a
 * sub-run of the run that called the tool, and a standalone call writes them to
 * a run of its own. Everything after that, from the request body to the way
 * failures end the run, is the same, and lives in {@link metered}.
 */
export interface MeterBackend {
  readonly driver: StorageDriver
  readonly scope: ConversationScope
  /** Opens the run the first model call is written to, with its `run.started` staged. */
  open(): Promise<CallRun>
  /** Whether the conversation was marked deleted. It takes no more streams once it was. */
  deleted(): boolean | Promise<boolean>
  readonly blobBodiesOver?: number
  readonly signal?: AbortSignal
}

/** What a failed call or a failed tool is recorded as. A {@link ToolError} keeps its code. */
export function failureOf(error: unknown): Failure {
  return {
    code: error instanceof ToolError ? error.code : 'model-call-failed',
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof ToolError ? { retriable: error.retriable } : {}),
  }
}

const UTF8 = new TextEncoder()

/** Where a body is kept: the conversation it belongs to, and the host's cutoff. */
export type BodyStore = Pick<MeterBackend, 'driver' | 'scope' | 'blobBodiesOver'>

/**
 * What {@link bodyPart} does when the blob it needs cannot be written.
 *
 * `throw` is for a body written before the money is spent, which is a request.
 * A destroyed conversation then refuses the call with `conversation-deleted`,
 * and any other failure comes back as it was. Putting the text inline instead
 * would write a record the destroy was meant to prevent, for a call that has
 * not happened yet.
 *
 * `inline` is for a body written after, which is a response or a tool's detail.
 * The call has been paid for by then, and losing its record over a blob would
 * lose the spend with it. So the text rides in the event instead. A
 * conversation destroyed in the meantime still refuses that event, and the
 * caller learns of the destroy there.
 */
export type BlobFailure = 'throw' | 'inline'

/**
 * A JSON body as the part an event carries. Inline, or a reference once the
 * host's cutoff says the text is too big to ride in an event.
 *
 * Tagged here and never by the caller, so every body lands with the same tag
 * whatever the caller remembered to do.
 *
 * The blob is written before the event that names it, so a crash leaves a blob
 * nothing points at and never an event pointing at nothing.
 */
export async function bodyPart(
  store: BodyStore,
  text: string,
  options: { readonly onBlobFailure: BlobFailure },
): Promise<InlineContent | RefContent> {
  const inline = inlineText(text, ['internal'], 'application/json')
  if (store.blobBodiesOver === undefined || inline.bytes <= store.blobBodiesOver) return inline
  try {
    const uri = await store.driver.putBlob(store.scope, {
      hash: inline.hash,
      bytes: UTF8.encode(text),
    })
    return {
      kind: 'ref',
      uri,
      mediaType: inline.mediaType,
      bytes: inline.bytes,
      hash: inline.hash,
      tags: inline.tags,
    }
  } catch (error) {
    if (options.onBlobFailure === 'inline') return inline
    if (error instanceof StreamDestroyedError) {
      throw new ToolError(
        'conversation-deleted',
        'the conversation was destroyed, so the request body could not be kept',
      )
    }
    throw error
  }
}

/** The longest purpose a call may name. Long enough for a name, too short for a sentence. */
const MAX_PURPOSE_LENGTH = 64

/** Why `purpose` is refused, or undefined when it is fine or absent. */
function purposeProblem(purpose: string | undefined): string | undefined {
  if (purpose === undefined) return undefined
  if (purpose === '') return 'a call purpose must not be empty'
  if (purpose.length > MAX_PURPOSE_LENGTH) {
    return `a call purpose must be at most ${MAX_PURPOSE_LENGTH} characters`
  }
  return undefined
}

/**
 * Builds the meter for one tool call. Nothing is written until the handler
 * makes its first model call, so a handler that makes none opens no stream.
 */
export function openToolMeter(options: ToolMeterOptions): ToolMeterSession {
  return metered({
    driver: options.driver,
    scope: options.conversation.scope,
    async open() {
      const run = await openRun(options.driver, options.conversation, options.context, {
        parentRunId: options.parentRunId,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
      })
      run.stage(RUN_STARTED, { runKind: 'conversation' }, { toolCallId: options.toolCallId })
      return run
    },
    deleted: () => options.conversation.deleted,
    ...(options.blobBodiesOver === undefined ? {} : { blobBodiesOver: options.blobBodiesOver }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
}

/** The meter over any backend. Nothing is written until the first model call. */
export function metered(backend: MeterBackend): ToolMeterSession {
  const spent = new Map<string, number>()
  let run: CallRun | undefined
  let stepCount = 0
  let closed = false
  // The tail of the calls queued so far. Each call waits on the one before it.
  let queue: Promise<unknown> = Promise.resolve()

  async function subRun(): Promise<CallRun> {
    run ??= await backend.open()
    return run
  }

  async function call<T>(
    request: ToolModelRequest,
    send: (signal: AbortSignal | undefined) => Promise<ToolModelReply<T>>,
  ): Promise<T> {
    const writer = await subRun()
    // Before the step opens, so a body that cannot be kept leaves no step half
    // written.
    const sent = await bodyPart(backend, request.body, { onBlobFailure: 'throw' })
    const refs: StageRefs = { stepId: toStepId(`step_${ulid()}`) }
    const stepIndex = stepCount
    stepCount += 1
    writer.stage(STEP_STARTED, { stepIndex }, refs)
    const started = writer.stage(
      MODEL_REQUEST_STARTED,
      {
        providerId: request.providerId,
        model: request.model,
        renderedBytes: sent.bytes,
        request: sent,
        ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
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
      reply = await send(backend.signal)
    } catch (error) {
      const failure = failureOf(error)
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
    // The call is paid for now, so a blob that cannot be written puts the body
    // inline. The usage beside it must reach the log whatever the blob store did.
    const response = await bodyPart(backend, reply.body, { onBlobFailure: 'inline' })
    writer.stage(
      MODEL_RESPONSE_COMPLETED,
      {
        stopReason: reply.stopReason ?? 'end',
        usage,
        deltaCount: 0,
        ...(reply.firstTokenAt === undefined ? {} : { firstTokenAt: reply.firstTokenAt }),
        ...(reply.lastTokenAt === undefined ? {} : { lastTokenAt: reply.lastTokenAt }),
        response,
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
      // Refused before the queue, so a bad name opens no run and sends nothing.
      const problem = purposeProblem(request.purpose)
      if (problem !== undefined) return Promise.reject(new TypeError(problem))
      const result = queue.then(async () => {
        // Checked before the request goes out. A deleted conversation takes no
        // more streams, so a call made now would be spend nothing could record.
        if (await backend.deleted()) {
          throw new ToolError(
            'conversation-deleted',
            'the conversation was deleted, so the call was not sent',
          )
        }
        return await call(request, send)
      })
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
