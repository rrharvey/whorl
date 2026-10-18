/**
 * What is quietly holding a deletion, and what died without an event: the
 * questions in `docs/devtools.md`'s health view, answered by going and
 * looking rather than by keeping anything.
 */

import {
  findStalledRuns,
  MODEL_REQUEST_STARTED,
  readJsonlTail,
  type DiagnosticRecord,
} from '@rrharvey/whorl-diagnostics'
import type { ConversationScope, StorageDriver, StreamId } from '@rrharvey/whorl-log'
import { readerLag, type ReaderLag } from '@rrharvey/whorl-log'
import { findExpiredSuspensions, type SuspensionWait } from '@rrharvey/whorl-run'

export interface StalledRunView {
  readonly stream: StreamId
  readonly lastType: string
  readonly ageMs: number
}

export interface HealthReport {
  readonly readerLag: readonly ReaderLag[]
  readonly stalledRuns: readonly StalledRunView[]
  /** Every call this reads, not just how many — a caller acting on this needs the run and call ids. */
  readonly expiredSuspensions: readonly SuspensionWait[]
  /**
   * The tail of the fault channel, when a `diagnosticsFile` was given.
   * Absent, not empty, when none was — faults have no store of their own, so
   * "nothing to show" and "nobody told this function where to look" are
   * different answers and this keeps them apart.
   */
  readonly faults?: readonly DiagnosticRecord[]
}

export interface HealthOptions {
  /** Which projections to report lag for, by checkpoint name. Defaults to `['audit', 'metrics', 'scores']`. */
  readonly readers?: readonly string[]
  readonly now?: () => number
  /** The rotating JSONL file a `JsonlDiagnosticSink` writes, if the host runs one. */
  readonly diagnosticsFile?: string
  /** How many fault lines to read back. Defaults to 20. */
  readonly faultLines?: number
}

const DEFAULT_READERS = ['audit', 'metrics', 'scores']
const DEFAULT_FAULT_LINES = 20

/**
 * Reader lag on the conversation's own stream, stalled runs, suspensions past
 * their deadline, and — when told where to look — the fault channel's own
 * tail. All of it is a query, not state — nothing here is itself a reader
 * that could be mistaken for one belonging in a deletion register.
 */
export async function healthReport(
  driver: StorageDriver,
  scope: ConversationScope,
  options: HealthOptions = {},
): Promise<HealthReport> {
  const now = options.now ?? Date.now
  const stream: StreamId = { scope: 'conversation', ...scope }
  const readers = options.readers ?? DEFAULT_READERS

  const [lags, stalled, expired, faults] = await Promise.all([
    Promise.all(readers.map((reader) => readerLag(driver, reader, stream))),
    findStalledRuns({ driver, scope, openSpanTypes: [MODEL_REQUEST_STARTED] }),
    findExpiredSuspensions({ driver, scope, now }),
    options.diagnosticsFile === undefined
      ? undefined
      : readJsonlTail(options.diagnosticsFile, options.faultLines ?? DEFAULT_FAULT_LINES).then(
          (records) => records.filter((record) => record.kind === 'fault'),
        ),
  ])

  return {
    readerLag: lags,
    stalledRuns: stalled.map((run) => ({
      stream: run.stream,
      lastType: run.lastType,
      ageMs: now() - run.lastTs,
    })),
    expiredSuspensions: expired,
    ...(faults === undefined ? {} : { faults }),
  }
}
