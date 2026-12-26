/**
 * Where metrics rows go, and how they get added up.
 *
 * The store is exactly as dumb as the audit one: a single `append`, and the one
 * ordering rule that matters — **make the records durable, then move the
 * checkpoint. Never the other way round.** Deletion destroys a record once
 * every reader has passed it, so a checkpoint that runs ahead of the work it
 * claims destroys data nobody ever read. The two writes are not atomic, which
 * is why a row carries its source event's id: a restart folds those events
 * again, and a store keyed on that id overwrites instead of doubling.
 *
 * There is no read side on the interface. A host putting rows in a real
 * database queries them there, and a query surface here would put an index
 * requirement on every implementation to save one join.
 *
 * `@rharvey/whorl/sqlite-stores` has a store on the reference driver's file,
 * which keeps its rows across a restart and so can hold a real checkpoint. The
 * two ways out described below are what a volatile store needs instead.
 *
 * {@link MemoryMetricsStore.totals} and the database stores share {@link totalUp}.
 * It adds up stored rows for each query. A running total held in the fold
 * would depend on seeing every row in the same process. A restart would lose
 * that total, and folding the same event again could count its cost twice.
 */

import type { ConversationId, RunId } from '../events/index.js'
import type { ProjectionBatch, ProjectionStore } from '../log/index.js'
import { streamKey } from '../log/stream.js'
import type { MetricsRecord } from './record.js'

/**
 * The metrics rows one batch of events produced, written together with the
 * reader's new position.
 *
 * @stable
 */
export type MetricsBatch = ProjectionBatch<MetricsRecord>

/**
 * Keyed by record id and reader name, so folding the same event twice leaves one row.
 *
 * @stable
 */
export type MetricsStore = ProjectionStore<MetricsRecord>

/**
 * Which metrics rows to sum: by reader, conversation or run, with or without the runs beneath.
 *
 * @stable
 */
export interface TotalsQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly conversationId?: ConversationId
  readonly runId?: RunId
  /** Include the sub-runs of the named run or experiment. Defaults to true. */
  readonly includeSubRuns?: boolean
  /**
   * The runs whose `eval` block names this experiment and their sub-runs.
   * With `includeSubRuns: false`, only rows that name the experiment count.
   * With `runId`, a row must match both filters.
   */
  readonly experimentRef?: string
  /** One agent's spend, from `agent` on `run.started`. Rows of runs with no agent never match. */
  readonly agent?: string
}

/**
 * Counts, tokens, time and cost summed over a set of metrics rows.
 *
 * @stable
 */
export interface MetricsTotals {
  readonly modelCalls: number
  readonly toolCalls: number
  readonly runs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  /**
   * Summed over priced rows only. Absent when nothing could be priced. It
   * covers the model calls whorl made itself. Anything a tool spent inside its
   * handler is the host's to record and add.
   */
  readonly cost?: {
    readonly currency: string
    readonly amount: number
    /** Every sheet that contributed, so a total spanning two of them shows it. */
    readonly priceSheetVersions: readonly string[]
  }
  /**
   * Rows that carried spend nobody could price. A total with this above zero is
   * not a bill — and a total that silently left them out would be worse than no
   * total at all.
   */
  readonly unpriced: number
  /**
   * Model calls that may have been billed and have no usage, reported or
   * estimated: a request whose process died, closed by recovery, and a failed
   * call that had already streamed output. The provider may have billed each
   * one, so a total with this above zero is a floor. A spend cap reading it should treat it the
   * way it treats `unpriced`.
   */
  readonly unmetered: number
}

/**
 * A metrics store that keeps everything in a Map. For tests and for reading a
 * short-lived process's numbers — it is durable for exactly as long as the
 * process is.
 *
 * **A volatile store must not be left with a durable checkpoint.** The
 * checkpoint lives in the driver and survives a restart; these rows do not. Pair
 * the two and the second start folds nothing, because the checkpoint says it has
 * all been read, while the rows that reading produced are gone. Two ways out,
 * and the second is usually what you want:
 *
 * - Register a different reader name each run, so the fold starts at 0. Costs a
 *   checkpoint row per run, which the deletion gate ignores because nothing
 *   registered them.
 * - Wrap it in a store that claims `savesCheckpoint: true` and writes no
 *   checkpoint at all. The projection then saves none, every start folds the
 *   whole stream again, and the rows are always complete.
 *
 * Either way, do not register a volatile reader with the deletion gate. A gating
 * reader is one that has genuinely kept what it read.
 *
 * @stable
 */
export class MemoryMetricsStore implements MetricsStore {
  readonly #records = new Map<string, MetricsRecord>()

  append(batch: MetricsBatch): Promise<void> {
    for (const record of batch.records) this.#records.set(key(record.reader, record.id), record)
    return Promise.resolve()
  }

  /** Every row held, in insertion order. */
  records(): readonly MetricsRecord[] {
    return [...this.#records.values()]
  }

  get(reader: string, id: string): MetricsRecord | undefined {
    return this.#records.get(key(reader, id))
  }

  get size(): number {
    return this.#records.size
  }

  totals(query: TotalsQuery = {}): MetricsTotals {
    return totalUp(this.records(), query)
  }
}

/**
 * Adds up whichever rows the query selects. Exported so a host store can reuse it.
 *
 * @advanced
 */
export function totalUp(records: readonly MetricsRecord[], query: TotalsQuery = {}): MetricsTotals {
  const scoped = records.filter(
    (record) =>
      (query.reader === undefined || record.reader === query.reader) &&
      (query.conversationId === undefined || record.conversationId === query.conversationId),
  )
  const matchesRun = runFilter(scoped, query)

  let modelCalls = 0
  let toolCalls = 0
  let runs = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let amount = 0
  let currency: string | undefined
  let unpriced = 0
  let unmetered = 0
  const sheets = new Set<string>()

  for (const record of scoped) {
    if (!matchesRun(record)) continue
    if (query.agent !== undefined && record.agent !== query.agent) continue
    if (record.kind === 'model-call') modelCalls += 1
    if (record.kind === 'tool-call') toolCalls += 1
    if (record.kind === 'run') runs += 1

    // A call that may have been billed and reported no usage. An abandoned
    // request never heard back. A failed call that streamed output was
    // answered, so the provider charged for at least that output.
    if (
      record.kind === 'model-call' &&
      record.usage === undefined &&
      (record.outcome === 'abandoned' ||
        (record.outcome === 'failed' && (record.deltaCount ?? 0) > 0))
    ) {
      unmetered += 1
    }
    // Tool-call and step rows carry no tokens and no cost. Whorl cannot see what
    // a tool spends inside itself, so a host adds that from its own records.
    if (record.kind !== 'model-call' && record.kind !== 'run') continue
    if (record.usage !== undefined) {
      inputTokens += record.usage.inputTokens
      outputTokens += record.usage.outputTokens
      cacheReadTokens += record.usage.cacheReadTokens ?? 0
      cacheWriteTokens += record.usage.cacheWriteTokens ?? 0
    }
    const cost = record.cost
    if (cost?.state === 'priced') {
      amount += cost.amount
      currency ??= cost.currency
      sheets.add(cost.priceSheetVersion)
    } else if (cost !== undefined && record.usage !== undefined) {
      // Spend that exists and could not be priced. A row with no usage at all
      // had nothing to price, so it is not a gap in the bill.
      unpriced += 1
    }
  }

  return {
    modelCalls,
    toolCalls,
    runs,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    ...(currency === undefined
      ? {}
      : { cost: { currency, amount, priceSheetVersions: [...sheets].toSorted() } }),
    unpriced,
    unmetered,
  }
}

/**
 * A summary has its own stream and carries no eval block. Follow the links
 * from each trial before filtering individual rows by agent. The caller can
 * also name a run anywhere in that tree, so walk the two filters separately.
 */
function runFilter(
  records: readonly MetricsRecord[],
  { runId, experimentRef, includeSubRuns }: TotalsQuery,
): (record: MetricsRecord) => boolean {
  const direct = (record: MetricsRecord) =>
    (runId === undefined || record.runId === runId) &&
    (experimentRef === undefined || record.eval?.experimentRef === experimentRef)
  if (includeSubRuns === false || (runId === undefined && experimentRef === undefined)) {
    return direct
  }

  const byRun = new Set<string>()
  const byExperiment = new Set<string>()
  const children = new Map<string, Set<string>>()
  for (const record of records) {
    if (record.runId === undefined) continue
    const id = runKey(record, record.runId)
    if (record.runId === runId) byRun.add(id)
    if (experimentRef !== undefined && record.eval?.experimentRef === experimentRef) {
      byExperiment.add(id)
    }
    if (record.parentRunId === undefined) continue
    const parent = runKey(record, record.parentRunId)
    // The child may have closed a span before its parent produced any rows.
    if (record.parentRunId === runId) byRun.add(parent)
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, new Set([id]))
    else siblings.add(id)
  }

  // A Set visits entries added during iteration, so it reaches every depth
  // and visits a run only once even when both parent and child name the experiment.
  for (const included of [byRun, byExperiment]) {
    for (const parent of included) {
      for (const child of children.get(parent) ?? []) included.add(child)
    }
  }

  return (record) => {
    if (record.runId === undefined) return direct(record)
    const id = runKey(record, record.runId)
    return (
      (runId === undefined || byRun.has(id)) &&
      (experimentRef === undefined || byExperiment.has(id))
    )
  }
}

/** A reader follows a run only in the tenant and conversation that own its stream. */
function runKey(record: MetricsRecord, runId: RunId): string {
  const { reader, tenantId, conversationId } = record
  return key(reader, streamKey({ scope: 'run', tenantId, conversationId, runId }))
}

/** Length-prefixed, like `streamKey`, so no reader name can be built to collide with another. */
function key(reader: string, id: string): string {
  return `${reader.length}:${reader}/${id}`
}
