/**
 * Sampled capture: which recorded runs are worth promoting into cases.
 *
 * This is not a pipeline. It is a read of what the log already holds plus a
 * rule over the result — "one in every N successful runs, every failed run" —
 * and then the ordinary capture, once per run it picked. Nothing here is a
 * projection with a checkpoint, and nothing here registers to be told about
 * anything: a sampler that falls behind and loses a run to destruction captures
 * the next one, where a sampler holding a position would hold every deletion in
 * the tenant behind it.
 *
 * The rule is applied to a list rather than to a stream of runs as they end, so
 * running it twice over the same conversation picks the same runs. Capture
 * dedupes on the run and its entry point anyway, so a second pass over ground
 * already covered writes nothing and does not move the dataset's version.
 */

import type { RunId } from '../events/index.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import { readStream, RUN_CANCELLED, RUN_COMPLETED, RUN_FAILED } from '../run/index.js'

/**
 * How a recorded run ended.
 *
 * `unfinished` is a run whose stream has no ending on it: it is still going, or
 * the process died. Either way it is not a finished exchange, and a case cut
 * out of one would be cut at a point nothing chose.
 *
 * @stable
 */
export type RunOutcome = 'completed' | 'failed' | 'cancelled' | 'unfinished'

/**
 * A run in the log, with how it ended and its parent run if it has one.
 *
 * @stable
 */
export interface RecordedRun {
  readonly runId: RunId
  readonly outcome: RunOutcome
  /** Set on a sub-run — a compaction's summarization, a judge. Absent for a conversation's own run. */
  readonly parentRunId?: RunId
}

/**
 * Which finished runs to capture as cases: one in every so many successes, and
 * optionally every failure.
 *
 * @stable
 */
export interface SamplingRule {
  /**
   * Capture one in every this many successful runs — the first of each group of
   * that many, in the order the driver lists them. 1 takes every one; anything
   * below 1 takes none, which is how "only the failures" is said.
   */
  readonly everyNthSuccess: number
  /**
   * Capture every run that did not complete. Defaults to true: a run that
   * failed is usually the case somebody wanted, and there are far fewer of them.
   */
  readonly captureFailures?: boolean
  /**
   * Include sub-runs. Defaults to false — a compaction is part of its parent's
   * exchange rather than an exchange of its own, and capturing one would make a
   * case whose transcript is somebody else's working notes.
   */
  readonly includeSubRuns?: boolean
}

/**
 * Every run recorded in one conversation, with how it ended.
 *
 * One read per run stream. A conversation holds few runs, so this is not where
 * the time goes, and it is the same walk fixture loading already makes.
 *
 * @advanced
 */
export async function listRecordedRuns(
  driver: StorageDriver,
  scope: ConversationScope,
): Promise<readonly RecordedRun[]> {
  const streams = (await driver.listStreams(scope)).filter((stream) => stream.scope === 'run')
  const runs: RecordedRun[] = []
  for (const stream of streams) {
    // One stream at a time, in the order the driver listed them, so two passes
    // over the same conversation pick the same runs.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const events = await readStream(driver, stream)
    const parentRunId = events[0]?.parentRunId
    runs.push({
      runId: stream.runId,
      outcome: outcomeOf(events),
      ...(parentRunId === undefined ? {} : { parentRunId }),
    })
  }
  return runs
}

/**
 * The same, for a caller that already has the records rather than the driver.
 *
 * @internal
 */
export function outcomeOf(events: readonly { readonly type: string }[]): RunOutcome {
  for (const event of events) {
    if (event.type === RUN_COMPLETED) return 'completed'
    if (event.type === RUN_FAILED) return 'failed'
    if (event.type === RUN_CANCELLED) return 'cancelled'
  }
  return 'unfinished'
}

/**
 * Which of these runs the rule says to capture, in the order they were given.
 *
 * @stable
 */
export function selectForCapture(
  runs: readonly RecordedRun[],
  rule: SamplingRule,
): readonly RecordedRun[] {
  const captureFailures = rule.captureFailures ?? true
  const includeSubRuns = rule.includeSubRuns ?? false
  const picked: RecordedRun[] = []
  let successes = 0

  for (const run of runs) {
    if (!includeSubRuns && run.parentRunId !== undefined) continue
    // A run still going has no ending to cut a case at, so it is never picked.
    // The next pass will find it finished.
    if (run.outcome === 'unfinished') continue
    if (run.outcome !== 'completed') {
      if (captureFailures) picked.push(run)
      continue
    }
    if (rule.everyNthSuccess >= 1 && successes % rule.everyNthSuccess === 0) picked.push(run)
    successes += 1
  }

  return picked
}
