/**
 * A scripted {@link ModelAdapter}, for tests.
 *
 * Not exported from `index.ts`. It is a test double, not public surface — a
 * host that wants a fake writes one, and shipping this would make its script
 * shape something we had to keep working.
 */

import type { ToolCall } from '@rrharvey/whorl-conversation'
import { inlineText } from './content.js'
import {
  ModelStreamError,
  type ModelAdapter,
  type ModelDelta,
  type ModelResponse,
  type ModelRetryNotice,
  type ModelUsage,
  type PartialResponse,
  type SendOptions,
  type StopReason,
} from './model.js'
import type { ProviderRequest } from './render.js'

export interface FakeScript {
  /** Delivered in order, each through `onDelta` before the promise settles. */
  readonly deltas?: readonly ModelDelta[]
  /** What the response asks for. A script with these makes the loop take another step. */
  readonly toolCalls?: readonly ToolCall[]
  readonly stopReason?: StopReason
  readonly usage?: ModelUsage
  /** Delivered in order through `onRetry` before any delta. `attempt` is filled in. */
  readonly retries?: readonly Omit<ModelRetryNotice, 'attempt'>[]
  /** Throws a {@link ModelStreamError} after this many deltas have gone out. */
  readonly failAfter?: number
  readonly failure?: {
    readonly code: string
    readonly message: string
    readonly retriable?: boolean
  }
}

const DEFAULT_USAGE: ModelUsage = {
  normalized: { inputTokens: 10, outputTokens: 5 },
  provider: { input_tokens: 10, output_tokens: 5 },
}

export interface FakeModel extends ModelAdapter {
  /** Every request it was sent, so a test can assert on the bytes. */
  readonly sent: readonly ProviderRequest[]
}

/**
 * One script, or one per step.
 *
 * A list is how a test scripts a loop: step 0 asks for a tool, step 1 answers.
 * The last entry repeats, so a two-entry script does not fall off the end if
 * the loop takes a third step — which is itself worth asserting on.
 */
export function fakeModel(script: FakeScript | readonly FakeScript[] = {}): FakeModel {
  const sent: ProviderRequest[] = []
  const scripts: readonly FakeScript[] = Array.isArray(script) ? script : [script]

  return {
    providerId: 'fake',
    sent,
    // eslint-disable-next-line -- the interface returns a promise; nothing here awaits
    async send(request: ProviderRequest, options: SendOptions): Promise<ModelResponse> {
      const step = Math.min(sent.length, scripts.length - 1)
      const current: FakeScript = scripts[step] ?? {}
      const deltas = current.deltas ?? [{ kind: 'output', text: 'hi there' }]
      sent.push(request)
      const text: string[] = []
      let count = 0
      let firstTokenAt: number | undefined

      const partial = (): PartialResponse => ({
        parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
        deltaCount: count,
        ...(current.toolCalls === undefined ? {} : { toolCalls: current.toolCalls }),
        ...(firstTokenAt === undefined ? {} : { firstTokenAt, lastTokenAt: firstTokenAt + count }),
      })

      for (const [index, retry] of (current.retries ?? []).entries()) {
        options.onRetry?.({ ...retry, attempt: index + 1 })
      }

      for (const delta of deltas) {
        if (current.failAfter !== undefined && count >= current.failAfter) {
          const failure = current.failure ?? { code: 'stream-broken', message: 'the stream broke' }
          const retriable = failure.retriable ?? false
          throw new ModelStreamError(failure.code, failure.message, partial(), { retriable })
        }
        firstTokenAt ??= 1_770_000_000_000
        if (delta.kind === 'output') text.push(delta.text)
        count += 1
        options.onDelta?.(delta)
      }

      const finished: PartialResponse = partial()
      return {
        parts: finished.parts,
        deltaCount: finished.deltaCount,
        ...(current.toolCalls === undefined ? {} : { toolCalls: current.toolCalls }),
        ...(finished.firstTokenAt === undefined
          ? {}
          : { firstTokenAt: finished.firstTokenAt, lastTokenAt: finished.lastTokenAt }),
        stopReason: current.stopReason ?? (current.toolCalls === undefined ? 'end' : 'tool-use'),
        usage: current.usage ?? DEFAULT_USAGE,
      }
    },
  }
}
