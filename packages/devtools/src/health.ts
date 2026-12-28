/**
 * What is quietly holding a deletion, and what died without an event: the
 * questions the dev tools' health strip answers, by going and looking rather
 * than by keeping anything.
 */

import {
  findStalledRuns,
  MODEL_REQUEST_STARTED,
  readJsonlTail,
  type DiagnosticRecord,
} from '@rharvey/whorl/diagnostics'
import { findMarkedConversations } from '@rharvey/whorl/conversation'
import type { ConversationId } from '@rharvey/whorl/events'
import type { ConversationScope, StorageDriver, StreamId } from '@rharvey/whorl/log'
import { readerLag, type ReaderLag } from '@rharvey/whorl/log'
import { findExpiredSuspensions, type SuspensionWait } from '@rharvey/whorl/run/advanced'

/**
 * A run stream that stopped mid-request, with its last event type and how long
 * ago it was written.
 *
 * @advanced
 */
export interface StalledRunView {
  readonly stream: StreamId
  readonly lastType: string
  readonly ageMs: number
}

/**
 * How far behind each reader is, which runs look stalled, and which suspended
 * tool calls have expired.
 *
 * @advanced
 */
export interface HealthReport {
  /**
   * One entry per reader that has saved a place on the conversation's stream.
   * A reader that never saved one is left out, because its lag would be the
   * whole length of the stream and would read as a reader that fell behind.
   */
  readonly readerLag: readonly ReaderLag[]
  /**
   * The readers the caller named in `readers` that have never saved a place on
   * this stream. Either nothing runs them here or they have not folded their
   * first record yet. Empty when the caller named none.
   */
  readonly notStarted: readonly string[]
  /**
   * Runs that asked the model something and have written nothing for two
   * minutes. A younger wait is left out, because a model that is still
   * answering leaves the same record behind as a process that died.
   */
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
  /**
   * Every conversation in the tenant that is marked deleted and still stored,
   * longest wait first, when `markedForDeletion` was asked for. Each one is
   * frozen and hidden, waiting for its readers or for someone to ask again.
   */
  readonly markedForDeletion?: readonly {
    readonly conversationId: ConversationId
    readonly markedAt: number
    readonly waitedMs: number
  }[]
}

/**
 * Which readers to report on, and when a run counts as stalled.
 *
 * @internal
 */
export interface HealthOptions {
  /**
   * The readers the host expects on this stream, by checkpoint name. A named
   * reader with a saved place is reported in `readerLag`, and one without is
   * listed in `notStarted`. Omit it to report every reader that has saved a
   * place, whatever its name, and nothing else.
   */
  readonly readers?: readonly string[]
  readonly now?: () => number
  /** The rotating JSONL file a `JsonlDiagnosticSink` writes, if the host runs one. */
  readonly diagnosticsFile?: string
  /** How many fault lines to read back. Defaults to 20. */
  readonly faultLines?: number
  /**
   * Also list the tenant's conversations that are marked deleted and still
   * stored. Off by default, because finding them reads every conversation in
   * the tenant.
   */
  readonly markedForDeletion?: boolean
}

const DEFAULT_FAULT_LINES = 20

/**
 * How long a model call may go without an answer before its run is reported as
 * stalled. The log holds nothing between a request and its response, so only
 * the wait tells a slow answer from a dead process. Most answers finish well
 * inside this.
 */
const STALLED_AFTER_MS = 2 * 60 * 1000

/**
 * Reader lag on the conversation's own stream, stalled runs, suspensions past
 * their deadline, and — when told where to look — the fault channel's own
 * tail. All of it is a query, not state — nothing here is itself a reader
 * that could be mistaken for one belonging in a deletion register.
 *
 * @internal
 */
export async function healthReport(
  driver: StorageDriver,
  scope: ConversationScope,
  options: HealthOptions = {},
): Promise<HealthReport> {
  const now = options.now ?? Date.now
  const stream: StreamId = { scope: 'conversation', ...scope }

  // The driver lists only readers that have saved a place, so this list is
  // what tells a reader that stalled from one that never ran.
  const started = (await driver.listCheckpoints(stream)).map((checkpoint) => checkpoint.reader)
  const expected = options.readers ?? started
  const readers = expected.filter((reader) => started.includes(reader))
  const notStarted = expected.filter((reader) => !started.includes(reader))

  const [lags, stalled, expired, faults, marked] = await Promise.all([
    Promise.all(readers.map((reader) => readerLag(driver, reader, stream))),
    findStalledRuns({ driver, scope, openSpanTypes: [MODEL_REQUEST_STARTED] }),
    findExpiredSuspensions({ driver, scope, now }),
    options.diagnosticsFile === undefined
      ? undefined
      : readJsonlTail(options.diagnosticsFile, options.faultLines ?? DEFAULT_FAULT_LINES).then(
          (records) => records.filter((record) => record.kind === 'fault'),
        ),
    options.markedForDeletion === true
      ? findMarkedConversations({ driver, tenantId: scope.tenantId, now })
      : undefined,
  ])

  return {
    readerLag: lags,
    notStarted,
    stalledRuns: stalled
      .map((run) => ({ stream: run.stream, lastType: run.lastType, ageMs: now() - run.lastTs }))
      .filter((run) => run.ageMs >= STALLED_AFTER_MS),
    expiredSuspensions: expired,
    ...(faults === undefined ? {} : { faults }),
    ...(marked === undefined
      ? {}
      : {
          markedForDeletion: marked.map((waiting) => ({
            conversationId: waiting.scope.conversationId,
            markedAt: waiting.markedAt,
            waitedMs: waiting.waitedMs,
          })),
        }),
  }
}
