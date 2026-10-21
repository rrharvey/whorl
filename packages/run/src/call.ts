/**
 * One model call made outside any turn, written to the log.
 *
 * A host calls a model for work that is not a conversation: reading a recipe off
 * a web page, checking one for allergens, scoring a draft. Each of those is spend
 * and each had a prompt, and without this the log knew about neither. This is the
 * same record a tool's own model call leaves, for a caller that has no turn and
 * no tool call: a run of kind `call` holding one step, with the request body on
 * `model.request.started`, written before the call goes out, and the response
 * body on `model.response.completed`. A `purpose` on the request names what
 * the call was for, so a reader can tell an import from a check by that alone.
 *
 * The run lives in a conversation the host names. The conversation is the unit of
 * deletion, so a host that wants its background calls to go when a household's
 * data does keeps them in a conversation under that household's tenant. Nothing
 * else about the conversation is needed. No message is ever appended to it, and
 * the call never opens a writer on it. A conversation writer takes over the
 * conversation's writer slot, so calls from two requests at once would cut each
 * other off. A run stream's writer slot is its own, so these do not.
 *
 * What a conversation writer would have enforced, this checks. A conversation
 * marked deleted takes no more calls. A conversation that was never opened has no
 * stream to read and counts as live.
 */

import { foldStream, type CommandContext } from '@rrharvey/whorl-conversation'
import type { RunId } from '@rrharvey/whorl-events'
import {
  StreamDestroyedError,
  type ConversationScope,
  type LogNotifier,
  type StorageDriver,
} from '@rrharvey/whorl-log'
import { ToolError, type ToolModelReply, type ToolModelRequest } from '@rrharvey/whorl-tools'
import { RUN_STARTED } from './events.js'
import { failureOf, metered } from './meter.js'
import { openCallRun } from './writer.js'

export interface ModelCallOptions {
  readonly driver: StorageDriver
  /** The conversation the call is recorded under. */
  readonly scope: ConversationScope
  /**
   * Who the call is for. `initiator` is `system` for background work and
   * `user` when a person's request made the call, and `principal` is the
   * host-issued stand-in for that person. `causedBy` links the call to the event
   * that led to it, when there is one.
   */
  readonly context: CommandContext
  /**
   * Keep the request and response bodies in the conversation's blob store when
   * either is longer than this many bytes, and write a reference to it on the
   * event. Unset means the bodies always ride in the events. A call that sends
   * images or a whole web page wants this set.
   */
  readonly blobBodiesOver?: number
  /**
   * Called with the run's id as soon as the run is opened, before the request
   * is made. A host that follows the run's stream, such as a metrics projection,
   * can follow exactly that one. The follower is released when the run ends, so
   * nothing stays behind per household. An error it throws is swallowed, because
   * a call must not fail for a listener.
   */
  readonly onRunOpened?: (runId: RunId) => void
  readonly now?: () => number
  readonly notifier?: LogNotifier
  readonly signal?: AbortSignal
}

/**
 * Whether the conversation was marked deleted. A conversation with no stream
 * has nothing to read, which is a live conversation.
 */
async function conversationDeleted(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<boolean> {
  const tree = await foldStream(driver, { scope: 'conversation', ...scope })
  return tree.deleted
}

/**
 * Records one model call, then makes it, and records how it ended.
 *
 * `request.body` is written to the log before `send` runs. If it cannot be made
 * durable, `send` never runs, and the error comes back to the caller. The reply's
 * `body` is written with the usage once `send` returns. A call that fails is
 * recorded as failed and the error is rethrown unchanged.
 *
 * A `purpose` that is empty or longer than 64 characters is refused with a
 * `TypeError` before anything is written.
 *
 * The call is refused with the code `conversation-deleted` when the conversation
 * was marked deleted or has been destroyed.
 */
export async function recordModelCall<T>(
  options: ModelCallOptions,
  request: ToolModelRequest,
  send: (signal: AbortSignal | undefined) => Promise<ToolModelReply<T>>,
): Promise<T> {
  const { driver, scope } = options
  const session = metered({
    driver,
    scope,
    async open() {
      const run = await openCallRun(driver, scope, options.context, {
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.notifier === undefined ? {} : { notifier: options.notifier }),
      })
      run.stage(RUN_STARTED, { runKind: 'call' })
      try {
        options.onRunOpened?.(run.runId)
      } catch {
        // A listener's failure is its own.
      }
      return run
    },
    deleted: () => conversationDeleted(driver, scope),
    ...(options.blobBodiesOver === undefined ? {} : { blobBodiesOver: options.blobBodiesOver }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })

  let value: T
  try {
    value = await session.meter.model(request, send)
  } catch (error) {
    // The run ends failed with the same code. Failing to write that ending is
    // not worth hiding the error the caller needs to see.
    await session.finish(failureOf(error)).catch(() => undefined)
    throw destroyedAsDeleted(error)
  }
  await session.finish()
  return value
}

/** A destroyed conversation refuses with the same code a marked one does. */
function destroyedAsDeleted(error: unknown): unknown {
  return error instanceof StreamDestroyedError
    ? new ToolError('conversation-deleted', 'the conversation was destroyed')
    : error
}
