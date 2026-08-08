/**
 * A scripted {@link ModelAdapter}, for tests.
 *
 * Not exported from `index.ts`. It is a test double, not public surface — a
 * host that wants a fake writes one, and shipping this would make its script
 * shape something we had to keep working.
 */

import { inlineText } from './content.js'
import {
  ModelStreamError,
  type ModelAdapter,
  type ModelDelta,
  type ModelResponse,
  type ModelUsage,
  type PartialResponse,
  type SendOptions,
  type StopReason,
} from './model.js'
import type { ProviderRequest } from './render.js'

export interface FakeScript {
  /** Delivered in order, each through `onDelta` before the promise settles. */
  readonly deltas?: readonly ModelDelta[]
  readonly stopReason?: StopReason
  readonly usage?: ModelUsage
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

export function fakeModel(script: FakeScript = {}): FakeModel {
  const sent: ProviderRequest[] = []
  const deltas = script.deltas ?? [{ kind: 'output', text: 'hi there' }]

  return {
    providerId: 'fake',
    sent,
    // eslint-disable-next-line -- the interface returns a promise; nothing here awaits
    async send(request: ProviderRequest, options: SendOptions): Promise<ModelResponse> {
      sent.push(request)
      const text: string[] = []
      let count = 0
      let firstTokenAt: number | undefined

      const partial = (): PartialResponse => ({
        parts: text.length === 0 ? [] : [inlineText(text.join(''), ['model-output'])],
        deltaCount: count,
        ...(firstTokenAt === undefined ? {} : { firstTokenAt, lastTokenAt: firstTokenAt + count }),
      })

      for (const delta of deltas) {
        if (script.failAfter !== undefined && count >= script.failAfter) {
          const failure = script.failure ?? { code: 'stream-broken', message: 'the stream broke' }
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
        ...(finished.firstTokenAt === undefined
          ? {}
          : { firstTokenAt: finished.firstTokenAt, lastTokenAt: finished.lastTokenAt }),
        stopReason: script.stopReason ?? 'end',
        usage: script.usage ?? DEFAULT_USAGE,
      }
    },
  }
}
