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
import type { NormalizedUsage } from '../run/index.js'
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
  /** Shown as JSON, for example a model call's request and response. */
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
