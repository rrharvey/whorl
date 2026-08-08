/**
 * One turn: assemble, render, send, append, flush.
 *
 * The order below is not arbitrary and is the thing this file exists to fix.
 *
 * ```
 * decide → render → renderedHash → stage context.assembled → hard-limit check
 *        → over? stage step.failed, flush, stop
 * ```
 *
 * `context.assembled` is written even when the step then fails the limit. The
 * record of what we tried to send is worth more than the tidiness of not
 * writing one for a failed step — a step that failed for being too big is
 * exactly the case somebody will want to read back.
 *
 * The hard-limit check lives here rather than in the policy because the payload
 * it measures does not exist until the renderer has run, and a loop between
 * measuring and deciding would put a decision back inside the render pass.
 */

import {
  currentPath,
  type ConversationWriter,
  type MessageDraft,
} from '@rharvey/whorl-conversation'
import { stepId as toStepId, ulid, type NodeId, type RunId } from '@rharvey/whorl-events'
import type { StorageDriver } from '@rharvey/whorl-log'
import type { CommandContext } from '@rharvey/whorl-conversation'
import { renderedHash } from './content.js'
import { DEFAULT_POLICY } from './default.js'
import {
  CONTEXT_ASSEMBLED,
  MODEL_REQUEST_STARTED,
  MODEL_RESPONSE_COMPLETED,
  MODEL_RESPONSE_FAILED,
  RUN_COMPLETED,
  RUN_FAILED,
  RUN_STARTED,
  STEP_COMPLETED,
  STEP_FAILED,
  STEP_STARTED,
  type RunKind,
} from './events.js'
import { ModelStreamError, type ModelAdapter, type ModelResponse } from './model.js'
import { AssemblyError, resolveConfig, type AssemblyConfig, type AssemblyPolicy } from './policy.js'
import type { Renderer, SamplingParams } from './render.js'
import { openRun, type TransientSink } from './writer.js'

export interface TurnRequest {
  readonly driver: StorageDriver
  /** Borrowed, never opened here. Opening a second handle would fence it. */
  readonly conversation: ConversationWriter
  /** `causedBy` is where the chain starts — for a normal turn, the user's message. */
  readonly context: CommandContext
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
  readonly model: string
  readonly sampling: SamplingParams
  readonly assembly: AssemblyConfig
  readonly policy?: AssemblyPolicy
  readonly runKind?: RunKind
  readonly runId?: RunId
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly sink?: TransientSink
  readonly signal?: AbortSignal
}

export interface TurnSucceeded {
  readonly ok: true
  readonly runId: RunId
  /** The assistant node. The conversation head now points at it. */
  readonly head: NodeId
  /** Its `seq` on the conversation stream, which is all read-your-writes needs. */
  readonly seq: number
  readonly response: ModelResponse
}

export interface TurnFailed {
  readonly ok: false
  readonly runId: RunId
  readonly code: string
  readonly message: string
  /** The partial answer, when there was one and it reached the tree. */
  readonly head?: NodeId
}

export type TurnResult = TurnSucceeded | TurnFailed

/** The interrupted assistant node. Partial output the user already read is a fact. */
function interruptedDraft(response: { readonly parts: MessageDraft['parts'] }): MessageDraft {
  return { role: 'assistant', parts: response.parts, interrupted: true }
}

/**
 * Runs one step and closes the run.
 *
 * Stage 3 does not loop. There are no tools, so nothing can ask for a second
 * step, and inventing regeneration here would be inventing a policy nobody has
 * argued for yet.
 */
export async function runTurn(request: TurnRequest): Promise<TurnResult> {
  const policy = request.policy ?? DEFAULT_POLICY
  const config = resolveConfig(request.assembly)
  const now = request.now ?? Date.now
  const stepId = toStepId(`step_${ulid()}`)
  const refs = { stepId }

  const run = await openRun(request.driver, request.conversation, request.context, {
    ...(request.runId === undefined ? {} : { runId: request.runId }),
    now,
    ...(request.sink === undefined ? {} : { sink: request.sink }),
  })

  /** Records the failure on both entities and makes the whole step durable. */
  const fail = async (
    code: string,
    message: string,
    head?: NodeId,
    retriable?: boolean,
  ): Promise<TurnFailed> => {
    const base = retriable === undefined ? { code, message } : { code, message, retriable }
    run.stage(STEP_FAILED, { ...base, stepIndex: 0 }, refs)
    const failed = run.stage(RUN_FAILED, base)
    await run.flushThrough(failed.seq)
    return { ok: false, runId: run.runId, code, message, ...(head === undefined ? {} : { head }) }
  }

  try {
    run.stage(RUN_STARTED, { runKind: request.runKind ?? 'conversation' })
    run.stage(STEP_STARTED, { stepIndex: 0 }, refs)

    const headBefore = request.conversation.head
    const assembledAt = now()

    let decision
    try {
      decision = policy.decide(
        {
          path: currentPath(request.conversation.tree),
          model: request.model,
          providerId: request.adapter.providerId,
          sampling: request.sampling,
          assembledAt,
        },
        config,
      )
    } catch (error) {
      if (!(error instanceof AssemblyError)) throw error
      return await fail(error.code, error.message)
    }

    const rendered = request.renderer.render({
      model: request.model,
      blocks: decision.blocks,
      sampling: request.sampling,
    })

    run.stage(
      CONTEXT_ASSEMBLED,
      {
        ...decision.recipe,
        rendererVersion: rendered.rendererVersion,
        renderedHash: renderedHash(rendered.body),
      },
      refs,
    )

    // Measured once, against the real limit, on the bytes that would actually
    // go out. There is no second eviction round: a loop between measuring and
    // deciding would put a decision back inside the render pass.
    const measured = config.estimator.measure(rendered.body.byteLength)
    if (measured > config.budgetLimit) {
      return await fail(
        'over-hard-limit',
        `the assembled payload measures ${measured} against a limit of ${config.budgetLimit}`,
      )
    }

    const started = run.stage(
      MODEL_REQUEST_STARTED,
      {
        providerId: rendered.providerId,
        model: rendered.model,
        renderedBytes: rendered.body.byteLength,
      },
      refs,
    )

    let response: ModelResponse
    try {
      response = await request.adapter.send(rendered, {
        onDelta: (delta) => run.delta(started.event.id, delta.kind, delta.text, refs),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
    } catch (error) {
      if (!(error instanceof ModelStreamError)) throw error
      const { partial } = error
      run.stage(
        MODEL_RESPONSE_FAILED,
        {
          code: error.code,
          message: error.message,
          retriable: error.retriable,
          parts: partial.parts,
          deltaCount: partial.deltaCount,
          ...(partial.usage === undefined ? {} : { usage: partial.usage }),
          ...(partial.firstTokenAt === undefined ? {} : { firstTokenAt: partial.firstTokenAt }),
          ...(partial.lastTokenAt === undefined ? {} : { lastTokenAt: partial.lastTokenAt }),
        },
        refs,
      )
      // Partial output the user already read is a fact, so it becomes a node —
      // through the same tier-1 path a whole answer takes. Nothing arrived,
      // nothing to record: an empty assistant turn would be a message that
      // never happened.
      let head: NodeId | undefined
      if (partial.parts.length > 0) {
        const appended = await run.appendMessage(interruptedDraft(partial), headBefore)
        if (appended.ok) head = appended.head
      }
      return await fail(error.code, error.message, head, error.retriable)
    }

    run.stage(
      MODEL_RESPONSE_COMPLETED,
      {
        stopReason: response.stopReason,
        usage: response.usage,
        deltaCount: response.deltaCount,
        ...(response.firstTokenAt === undefined ? {} : { firstTokenAt: response.firstTokenAt }),
        ...(response.lastTokenAt === undefined ? {} : { lastTokenAt: response.lastTokenAt }),
      },
      refs,
    )

    const draft: MessageDraft = {
      role: 'assistant',
      parts: response.parts,
      ...(response.reasoning === undefined ? {} : { reasoning: response.reasoning }),
    }
    const appended = await run.appendMessage(draft, headBefore)
    if (!appended.ok) {
      // The user forked while the model was streaming. Stage 3 does not invent
      // regeneration; it records that the answer had nowhere to go.
      return await fail('stale-head', 'the head moved while the model was answering')
    }

    run.stage(STEP_COMPLETED, { stepIndex: 0 }, refs)
    const finished = run.stage(RUN_COMPLETED, { stepCount: 1 })
    await run.flushThrough(finished.seq)

    return {
      ok: true,
      runId: run.runId,
      head: appended.head,
      seq: appended.seq,
      response,
    }
  } finally {
    await run.close()
  }
}
