/**
 * The model adapter: bytes out, a response back, deltas along the way.
 *
 * Two rules keep this provider-agnostic, and both are load-bearing rather than
 * stylistic.
 *
 * - **`providerId` is compared, never switched on.** The framework asks "does
 *   this reasoning block belong to the provider we are about to call", and
 *   nothing else. The moment a `switch` on it appears, every new provider is a
 *   change to the framework instead of a new package.
 * - **`usage.provider` is `unknown` and is never read.** It is carried so a
 *   host's metrics projection can find a field the normalized shape does not
 *   have. If the framework read it, the normalized shape would quietly stop
 *   being the contract.
 */

import type { ContentPart, ToolCallId } from '../events/index.js'
import type { ProviderReasoning, ToolCall } from '../conversation/index.js'
import type { ProviderRequest, Renderer } from './render.js'

/**
 * Why the model stopped.
 *
 * Nothing else in the record tells a reader the answer was cut off rather than
 * finished, and "the model ran out of room" and "the model was done" are
 * different facts that look identical in the transcript. `refusal` means the
 * model declined to answer, which a provider says in its own field. `other` is
 * where a provider-specific reason lands, so a new one never becomes an
 * unreadable event.
 *
 * @stable
 */
export type StopReason = 'end' | 'max-tokens' | 'stop-sequence' | 'tool-use' | 'refusal' | 'other'

/**
 * Token counts every provider is expected to report, normalized to one shape
 * so cost and metrics code never has to branch per provider.
 *
 * Each adapter translates its provider's numbers into these meanings, and the
 * framework only stores and adds them. The input side splits into three counts
 * that never overlap, so their sum is everything the request sent and each one
 * can carry its own price.
 *
 * @stable
 */
export interface NormalizedUsage {
  /**
   * Input the provider neither read from its cache nor wrote to it. A provider
   * that counts cached tokens inside its own input figure has them taken out
   * by its adapter.
   */
  readonly inputTokens: number
  /** Everything the model wrote, reasoning included. */
  readonly outputTokens: number
  /** Input the provider read from its cache. */
  readonly cacheReadTokens?: number
  /** Input the provider wrote to its cache for a later request to read. */
  readonly cacheWriteTokens?: number
  /**
   * The part of `outputTokens` the model spent reasoning. Left out by a
   * provider that does not report it apart. It is never priced on its own,
   * because `outputTokens` already holds it.
   */
  readonly reasoningTokens?: number
}

/**
 * The usage a model call reported, normalized for Whorl, plus the provider's own object.
 *
 * @stable
 */
export interface ModelUsage {
  readonly normalized: NormalizedUsage
  /** The provider's own object, verbatim. The framework never reads it. */
  readonly provider: unknown
}

/**
 * One piece of output as it arrived. The writer assigns its anchor and index.
 *
 * @stable
 */
export interface ModelDelta {
  readonly kind: 'output' | 'reasoning' | 'tool-arguments'
  readonly text: string
  /** Which call the JSON belongs to. Set on `tool-arguments` and nothing else. */
  readonly toolCallId?: ToolCallId
}

/**
 * One failed attempt the adapter chose to retry.
 *
 * Reported just before the wait begins, never awaited. The final failure is
 * not one of these. It arrives as a {@link ModelStreamError} instead.
 *
 * @stable
 */
export interface ModelRetryNotice {
  /** 1-based. The attempt that failed. The retry will be attempt + 1. */
  readonly attempt: number
  /** Same vocabulary as {@link ModelStreamError.code}. Stable and machine-readable. */
  readonly code: string
  /** For a human. Never parsed. */
  readonly message: string
  /** HTTP status, where the provider gave one. Absent on a connection error. */
  readonly status?: number
  /** How long the provider asked us to wait, read off its retry-after headers. */
  readonly retryAfterMs?: number
  /** How long the adapter will actually wait before the next attempt. */
  readonly delayMs: number
}

/**
 * Callbacks for streamed output and retries, and a signal to cancel the call.
 *
 * @stable
 */
export interface SendOptions {
  /** Called as bytes arrive, never awaited. A slow consumer must not skew timing. */
  readonly onDelta?: (delta: ModelDelta) => void
  /** Called once per failed attempt the adapter retries, never awaited. */
  readonly onRetry?: (retry: ModelRetryNotice) => void
  readonly signal?: AbortSignal
}

/**
 * What arrived before the stream broke. Enough to write an honest partial record.
 *
 * @stable
 */
export interface PartialResponse {
  readonly parts: readonly ContentPart[]
  readonly deltaCount: number
  readonly usage?: ModelUsage
  readonly firstTokenAt?: number
  readonly lastTokenAt?: number
  /**
   * The calls the model asked for, whole or not.
   *
   * On a partial response these may hold arguments whose JSON never finished.
   * That is deliberate: a half-asked question is still something the model did,
   * and dropping it here would leave the tree unable to say so. The policy is
   * what decides what to do with one.
   */
  readonly toolCalls?: readonly ToolCall[]
}

/**
 * A whole answer. The same shape as a partial one, plus what only a finished response has.
 *
 * @stable
 */
export interface ModelResponse extends PartialResponse {
  readonly reasoning?: ProviderReasoning
  readonly stopReason: StopReason
  /** Required here. A provider that reports nothing on success is a provider bug. */
  readonly usage: ModelUsage
}

/**
 * A callback plus a promise, not an async iterable.
 *
 * An iterable makes the adapter starvable by whoever is iterating it, and
 * `firstTokenAt` would then measure the consumer's event loop rather than the
 * provider. The completed response is the return value, so no caller can
 * consume the stream and forget to ask for the result.
 *
 * @stable
 */
export interface ModelAdapter {
  readonly providerId: string
  send(request: ProviderRequest, options: SendOptions): Promise<ModelResponse>
}

/**
 * Thrown when the stream breaks part-way, carrying what had arrived.
 *
 * The partial travels on the error rather than in a union return type, so
 * `send`'s success type stays a plain {@link ModelResponse} and a caller that
 * only handles the happy path cannot silently treat half an answer as a whole
 * one.
 *
 * @advanced
 */
export class ModelStreamError extends Error {
  override readonly name = 'ModelStreamError'
  readonly code: string
  readonly retriable: boolean
  readonly partial: PartialResponse

  constructor(
    code: string,
    message: string,
    partial: PartialResponse,
    options: { readonly retriable?: boolean; readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.code = code
    this.retriable = options.retriable ?? false
    this.partial = partial
  }
}

/**
 * One model provider as a single value: the renderer that builds its requests
 * and the adapter that sends them. A provider package builds one, such as
 * `anthropicProvider()`, and a host passes it wherever an agent runs.
 *
 * @stable
 */
export interface ModelProvider {
  readonly renderer: Renderer
  readonly adapter: ModelAdapter
}
