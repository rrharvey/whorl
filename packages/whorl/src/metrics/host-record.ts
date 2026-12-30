/**
 * Records a host keeps of the work its tools and checks did, asked for by run.
 *
 * Whorl hands every tool its run id and tool call id. A host that keeps its own
 * table of what a handler did, such as each paid call it made, keys that table
 * on those ids. A `HostRecordsProvider` is how a reader, such as the dev tools,
 * asks the host for those rows. The host owns the rows and their schema. A
 * host with no table of its own uses the recorder in `host-recorder.ts`,
 * whose `provider` answers the same way.
 *
 * The types live here, beside the price sheet, because both describe what a
 * run cost. An agent config can then carry a provider without depending on
 * the dev tools package.
 */

import type { RunId } from '../events/index.js'
import type { ConversationScope } from '../log/index.js'
import type { BlockRole, ModelSettings, NormalizedUsage, StopReason } from '../run/index.js'
import type { MeteredSpend } from './price.js'

/**
 * The token counts of a model call the host made, and which model made it.
 *
 * @stable
 */
export interface HostModelUsage {
  readonly providerId: string
  readonly model: string
  readonly usage: NormalizedUsage
}

/**
 * One piece of a message in a model call the host made.
 *
 * The kinds and field names match the parts of a request Whorl renders itself,
 * so a reader draws both the same way. Ids are plain strings and no file's
 * bytes are kept, because a host copies these from a provider's body. `other`
 * stands for a piece the host did not copy, such as an image, and `type` is
 * the provider's own word for it.
 *
 * @stable
 */
export type HostModelPart =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'tool-call'
      readonly toolCallId: string
      readonly name: string
      /** The arguments as JSON text. */
      readonly arguments: string
    }
  | {
      readonly kind: 'tool-result'
      readonly toolCallId: string
      readonly content: string
      readonly isError?: boolean
    }
  | { readonly kind: 'other'; readonly type: string }

/**
 * One message of a model call the host made: who spoke, and what they said.
 *
 * @stable
 */
export interface HostModelMessage {
  readonly role: BlockRole
  readonly parts: readonly HostModelPart[]
}

/**
 * What a model call the host made asked for.
 *
 * @stable
 */
export interface HostModelRequest {
  /** The instructions the request carried apart from its messages. */
  readonly system?: string
  readonly messages: readonly HostModelMessage[]
  /** The names of the tools the request offered, in its order. */
  readonly tools?: readonly string[]
  /** The settings the request named. One it left out is absent here too. */
  readonly modelSettings?: Partial<ModelSettings>
}

/**
 * What a model call the host made answered.
 *
 * @stable
 */
export interface HostModelResponse {
  /** What the model wrote. Absent on a record whose writer kept no bodies. */
  readonly parts?: readonly HostModelPart[]
  readonly stopReason?: StopReason
}

/**
 * One attempt of a host's model call that failed and went out again.
 *
 * @stable
 */
export interface HostModelAttempt {
  /** When the attempt failed, in milliseconds since the epoch. */
  readonly ts: number
  /** The provider's HTTP status. Absent when the failure had no response. */
  readonly status?: number
  readonly code?: string
  readonly message?: string
  /** How long the host waited before the next attempt. */
  readonly delayMs?: number
}

/**
 * Why a host's model call ended in an error.
 *
 * @stable
 */
export interface HostModelFailure {
  readonly code?: string
  readonly message?: string
  /** The provider's HTTP status. Absent when the failure had no response. */
  readonly status?: number
}

/**
 * The details of a host record that is a model call: what was asked, what
 * came back, each attempt that was sent again, and how it failed.
 *
 * Every provider's call has this one shape, so a reader needs no knowledge of
 * the provider. Which model answered and the tokens it used are the record's
 * `modelUsage`.
 *
 * @stable
 */
export interface HostModelCall {
  readonly request?: HostModelRequest
  readonly response?: HostModelResponse
  /** Each attempt that failed and went out again, oldest first. The last failure is `failure`. */
  readonly attempts?: readonly HostModelAttempt[]
  readonly failure?: HostModelFailure
}

/**
 * One thing a host recorded under a run, such as a paid call a tool made.
 *
 * @stable
 */
export interface HostRecord {
  /** The host's own id. Unique within one answer. */
  readonly id: string
  /** When it started, in milliseconds since the epoch, on the same clock as an event's `ts`. */
  readonly ts: number
  readonly endedTs?: number
  readonly runId: RunId
  /** The tool call it was made in, when there was one. */
  readonly toolCallId?: string
  /** A short word the host picks, such as `model` or `search`. */
  readonly kind: string
  /** One line for the row, such as `forecast-summary · small-model`. */
  readonly label: string
  readonly outcome?: 'running' | 'completed' | 'failed'
  /**
   * An amount in US dollars the host already knows. The price sheet wins over
   * it when the sheet can price the record's `modelUsage` and `spend`.
   */
  readonly costUsd?: number
  /** The step it was made in, counting from 0. A record with no tool call sits under this step. */
  readonly stepIndex?: number
  /** Token counts of a model call the host made. A reader prices them with its own price sheet. */
  readonly modelUsage?: HostModelUsage
  /**
   * Quantities that are not tokens, such as one paid search query, named the
   * way the price sheet names its meters.
   */
  readonly spend?: readonly MeteredSpend[]
  readonly facts?: Readonly<Record<string, string | number | boolean>>
  /** What the work was given, such as a search's query. Shown as JSON. */
  readonly input?: unknown
  /** What the work answered, such as a search's results. Shown as JSON. */
  readonly output?: unknown
  /** Set on a record that is a model call. A reader shows it the way it shows one of Whorl's own. */
  readonly modelCall?: HostModelCall
  /** Anything else, shown as JSON, for example a provider's own request and response bodies. */
  readonly payload?: unknown
}

/**
 * Answers with every record the host holds for these runs, in any order.
 *
 * The provider is a reader. It must not write, and the dev tools never call it
 * with a writer open on its behalf.
 *
 * @stable
 */
export type HostRecordsProvider = (
  scope: ConversationScope,
  runIds: readonly RunId[],
) => Promise<readonly HostRecord[]>
