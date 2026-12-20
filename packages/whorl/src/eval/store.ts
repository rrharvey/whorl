/**
 * Where scores go, and how they are read back.
 *
 * The store is as dumb as the audit and metrics ones, and follows the same
 * ordering rule: **make the records durable, then move the checkpoint. Never
 * the other way round.** Deletion destroys a record once every reader has
 * passed it, so a checkpoint that runs ahead of the work it claims destroys
 * data nobody ever read. The two writes are not atomic, which is why a row
 * carries a key derived from its source event: a restart folds those events
 * again, and a store keyed on that overwrites instead of doubling.
 *
 * {@link summarize} is a query over rows, never state the fold carries. That is
 * the same call metrics made about totals and for the same reason — a running
 * average held in a fold would depend on having seen every earlier row in the
 * same process, which a restart breaks and a re-fold double-counts.
 *
 * `SqliteEvalStore` in `@rrharvey/whorl/sqlite-stores` is the durable one. The
 * volatile store below still carries the warning every volatile store carries:
 * do not leave it paired with a durable checkpoint, and do not register it with
 * the deletion gate. A gating reader is one that has genuinely kept what it
 * read, and this one has not.
 */

import type { ConversationId } from '../events/index.js'
import type { ProjectionBatch, ProjectionStore } from '../log/index.js'
import type { RunKind } from '../run/index.js'
import type { ScoreRecord } from './record.js'

/**
 * The score rows one batch of events produced, written together with the reader's new position.
 *
 * @stable
 */
export type ScoreBatch = ProjectionBatch<ScoreRecord>

/**
 * Keyed by record id and reader name, so folding the same event twice leaves one row.
 *
 * @stable
 */
export type EvalStore = ProjectionStore<ScoreRecord>

/**
 * Which score rows to read: by reader, scorer, conversation, run kind or experiment.
 *
 * @stable
 */
export interface ScoreQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly scorerId?: string
  readonly conversationId?: ConversationId
  readonly runKind?: RunKind
  readonly experimentRef?: string
  /** One variant's rows. The baseline's are under its own reserved id, never under none. */
  readonly variantId?: string
  /** One case's rows, across however many trials ran it. */
  readonly caseRef?: string
  /**
   * Defaults to false, which is the opposite of the metrics query's default and
   * deliberately so. A sub-run's spend is part of its parent's bill; a
   * sub-run's score is its own. Counting a compaction's score among a cohort of
   * conversations would answer a question nobody asked.
   */
  readonly includeSubRuns?: boolean
}

/**
 * One scorer's results over whatever the query selected.
 *
 * Grouped by scorer **and version**, and never merged across versions.
 * Comparing scores from two versions of a scorer is a category error, and the
 * cheapest way to make it impossible is to never produce the merged number.
 *
 * @stable
 */
export interface ScoreSummary {
  readonly scorerId: string
  readonly scorerVersion: number
  /** Rows where the scorer produced a number. */
  readonly scored: number
  /** Rows where the scorer itself threw. Not zeros, and not part of the mean. */
  readonly errored: number
  /** Of the scored rows, how many carried a pass/fail verdict at all. */
  readonly judged: number
  /** Of the judged rows, how many passed. */
  readonly passed: number
  /**
   * Over the scored rows. All three are here or none of them is, so a reader
   * that found one needs no guard for the other two.
   */
  readonly mean?: number
  readonly min?: number
  readonly max?: number
}

/**
 * A score store that keeps everything in a Map. For tests and for reading a
 * short-lived process's scores — it is durable for exactly as long as the
 * process is. See the warning at the top of this file before pairing one with a
 * durable checkpoint.
 *
 * @stable
 */
export class MemoryEvalStore implements EvalStore {
  readonly #records = new Map<string, ScoreRecord>()

  append(batch: ScoreBatch): Promise<void> {
    for (const record of batch.records) this.#records.set(key(record.reader, record.id), record)
    return Promise.resolve()
  }

  /** Every row held, in insertion order. */
  records(): readonly ScoreRecord[] {
    return [...this.#records.values()]
  }

  get(reader: string, id: string): ScoreRecord | undefined {
    return this.#records.get(key(reader, id))
  }

  get size(): number {
    return this.#records.size
  }

  summarize(query: ScoreQuery = {}): readonly ScoreSummary[] {
    return summarize(this.records(), query)
  }
}

/**
 * Adds up whichever rows the query selects. Exported so a host store can reuse it.
 *
 * @advanced
 */
export function summarize(
  records: readonly ScoreRecord[],
  query: ScoreQuery = {},
): readonly ScoreSummary[] {
  const groups = new Map<string, ScoreRecord[]>()
  for (const record of records) {
    if (!matches(record, query)) continue
    const groupKey = key(record.scorerId, String(record.scorerVersion))
    const group = groups.get(groupKey)
    if (group === undefined) groups.set(groupKey, [record])
    else group.push(record)
  }

  const summaries: ScoreSummary[] = []
  for (const group of groups.values()) {
    // Every row in a group shares these two — that is what the group is.
    const [first] = group
    if (first === undefined) continue

    let errored = 0
    let judged = 0
    let passed = 0
    let total = 0
    let scored = 0
    let min: number | undefined
    let max: number | undefined

    for (const record of group) {
      if (record.outcome.state === 'failed') {
        errored += 1
        continue
      }
      scored += 1
      total += record.outcome.value
      min = min === undefined ? record.outcome.value : Math.min(min, record.outcome.value)
      max = max === undefined ? record.outcome.value : Math.max(max, record.outcome.value)
      if (record.outcome.passed !== undefined) {
        judged += 1
        if (record.outcome.passed) passed += 1
      }
    }

    summaries.push({
      scorerId: first.scorerId,
      scorerVersion: first.scorerVersion,
      scored,
      errored,
      judged,
      passed,
      ...(scored === 0 ? {} : { mean: total / scored }),
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
    })
  }

  return summaries.toSorted(
    (a, b) => a.scorerId.localeCompare(b.scorerId) || a.scorerVersion - b.scorerVersion,
  )
}

function matches(record: ScoreRecord, query: ScoreQuery): boolean {
  if (query.reader !== undefined && record.reader !== query.reader) return false
  if (query.scorerId !== undefined && record.scorerId !== query.scorerId) return false
  if (query.conversationId !== undefined && record.conversationId !== query.conversationId) {
    return false
  }
  if (query.runKind !== undefined && record.runKind !== query.runKind) return false
  if (query.experimentRef !== undefined && record.experimentRef !== query.experimentRef) {
    return false
  }
  if (query.variantId !== undefined && record.variantId !== query.variantId) return false
  if (query.caseRef !== undefined && record.caseRef !== query.caseRef) return false
  if (query.includeSubRuns !== true && record.parentRunId !== undefined) return false
  return true
}

/** Length-prefixed, like `streamKey`, so no name can be built to collide with another. */
function key(left: string, right: string): string {
  return `${left.length}:${left}/${right}`
}
