/**
 * The seam a replay hangs on: something that answers every tool call in place
 * of the registry.
 *
 * The interface lives here and the implementation lives elsewhere, the same
 * arrangement `ModelAdapter` has — the loop must not know whether it is being
 * replayed, so it consults a fulfiller if it was given one and otherwise runs
 * the handler, and that is the whole of what it knows.
 *
 * The one rule that shapes everything below: `fulfil` is total. There is no
 * "I have nothing for this" answer. A fulfiller that could hand a call back
 * would send a tool that changes the world off to change it, at the moment its
 * recorded answer was missing — the worst possible default, on the path nobody
 * tests. So a miss is an answer too: a failure, or a stand-in result.
 */

import type { ContentPart, ToolCallId } from '../events/index.js'
import type { ToolArguments, ToolDeclaration, ToolResult } from '../tools/index.js'
import type { Failure, FixtureProvenance } from './events.js'

/**
 * What the loop tells a fulfiller about the call it is about to answer.
 *
 * @stable
 */
export interface FulfilmentRequest {
  readonly toolCallId: ToolCallId
  readonly name: string
  /** Parsed once, by the loop, so a fulfiller never re-parses the model's JSON. */
  readonly arguments: ToolArguments
  /** The arguments exactly as the model produced them, for anything that wants the bytes. */
  readonly raw: ContentPart
  /**
   * What this run offered under this name. Always present — a call naming
   * something undeclared was denied before this was reached.
   */
  readonly declaration: ToolDeclaration
  readonly stepIndex: number
  readonly idempotencyKey: string
  readonly signal?: AbortSignal
}

/**
 * How a call was answered.
 *
 * `fixture` is where the answer came from, and is left out when there is no
 * recorded call behind it — a stand-in result made up from a declaration has
 * no source call, and inventing one would put a lie in a permanent event.
 *
 * @stable
 */
export type Fulfilment =
  | {
      readonly kind: 'result'
      readonly result: ToolResult
      readonly fixture?: FixtureProvenance
    }
  | {
      readonly kind: 'failure'
      readonly failure: Failure
      readonly fixture?: FixtureProvenance
    }

/**
 * Answers tool calls instead of the registry.
 *
 * Every call the run makes goes here, including calls to tools that have no
 * handler registered at all.
 *
 * @stable
 */
export interface ToolFulfiller {
  fulfil(request: FulfilmentRequest): Promise<Fulfilment> | Fulfilment
}
