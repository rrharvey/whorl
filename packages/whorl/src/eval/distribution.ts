/**
 * What an experiment produced, as distributions rather than as a verdict.
 *
 * A model call is live, so every trial is a sample and a per-case result is one
 * draw. This reports what the draws were: how many ran, how many the scorer
 * could score, how many passed of the ones that carried a verdict, and how far
 * apart the numbers were — per variant, and per case within a variant.
 *
 * **There is no winner in this output, and that is deliberate.** No p-value, no
 * confidence interval, no stopping rule, no ranking. Read the spread and decide.
 * Inference bolted onto a small sample invites false confidence faster than it
 * prevents it, and the cheapest way to keep a merged number from being read as
 * one is never to produce it — the same call `summarize` already makes about
 * comparing two versions of a scorer.
 *
 * **Variance and standard deviation are not that.** They describe the sample in
 * front of you: this case's three trials scored 1, 0 and 1. They make no claim
 * about a population, and they are exactly what "score spreads across trials"
 * asks for.
 *
 * **A variant's state comes from the execution, never from its rows.** A variant
 * abandoned after three failures and a variant that ran everything and scored
 * zero leave score rows that look alike. The state is what tells them apart, and
 * only `completed` means every planned execution ran.
 */

import type { CaseId } from './case.js'
import type { ExperimentExecution, VariantState } from './execution.js'
import type { ScoreRecord } from './record.js'

/**
 * One case's trials under one variant and one scorer.
 *
 * @stable
 */
export interface CaseDistribution {
  readonly caseRef: CaseId
  /** Rows for this case under this variant and scorer. */
  readonly trials: number
  readonly scored: number
  /** Rows where the scorer itself threw. Not zeros, and not part of the mean. */
  readonly errored: number
  readonly judged: number
  readonly passed: number
  readonly mean?: number
  readonly min?: number
  readonly max?: number
  /** Population variance over this case's scored trials. Absent below two of them. */
  readonly variance?: number
}

/**
 * One variant's results under one scorer.
 *
 * Grouped by scorer **and version**, and never merged across versions, for the
 * reason a score summary is not: two versions of a scorer are two different
 * measurements.
 *
 * @stable
 */
export interface VariantDistribution {
  readonly variantId: string
  /** From the execution. Anything but `completed` is not a fair thing to put beside another variant. */
  readonly state: VariantState
  readonly scorerId: string
  readonly scorerVersion: number
  /** Distinct cases with at least one row here. */
  readonly cases: number
  /**
   * Rows under this variant and scorer, which is not the same as executions. A
   * scorer that declined wrote no row, so the number of runs a variant actually
   * launched is `attemptedExecutions` on the execution.
   */
  readonly trials: number
  readonly scored: number
  readonly errored: number
  /** Of the scored rows, how many carried a pass/fail verdict at all. */
  readonly judged: number
  /** Of the judged rows, how many passed. Both are here so a pass rate is never read off a mean. */
  readonly passed: number
  readonly mean?: number
  readonly min?: number
  readonly max?: number
  /** Population standard deviation over every scored row here. Absent below two of them. */
  readonly stdDev?: number
  readonly perCase: readonly CaseDistribution[]
}

/**
 * Which scores to summarize: by reader, scorer and variant.
 *
 * @stable
 */
export interface DistributionQuery {
  /** Defaults to every reader in the store. */
  readonly reader?: string
  readonly scorerId?: string
  readonly variantId?: string
  /**
   * Defaults to false, matching the score query. A compaction inside an eval run
   * scores as itself, and its score is not the run's.
   */
  readonly includeSubRuns?: boolean
}

/**
 * Groups this execution's score rows by variant, scorer, and scorer version.
 *
 * Rows from other experiments are dropped: the ref on the execution is what
 * selects them, and it names this execution rather than the declaration, so two
 * runs of one experiment do not pool.
 *
 * A variant with no rows produces no group. That is not it being hidden — the
 * execution's own `variants` list says what happened to it and why, which is
 * more than an empty row could.
 *
 * @advanced
 */
export function distributionsOf(
  execution: ExperimentExecution,
  records: readonly ScoreRecord[],
  query: DistributionQuery = {},
): readonly VariantDistribution[] {
  const states = new Map<string, VariantState>(
    execution.variants.map((one) => [one.variantId, one.state]),
  )

  const groups = new Map<string, ScoreRecord[]>()
  for (const record of records) {
    if (!matches(record, execution.experimentRef, query)) continue
    // A row with no variant cannot be grouped by one, and every run this runner
    // launches carries one — including the baseline's.
    const { variantId } = record
    if (variantId === undefined) continue
    const groupKey = key(variantId, key(record.scorerId, String(record.scorerVersion)))
    const group = groups.get(groupKey)
    if (group === undefined) groups.set(groupKey, [record])
    else group.push(record)
  }

  const found: VariantDistribution[] = []
  for (const group of groups.values()) {
    const [first] = group
    if (first === undefined || first.variantId === undefined) continue
    found.push({
      variantId: first.variantId,
      state: states.get(first.variantId) ?? 'not-run',
      scorerId: first.scorerId,
      scorerVersion: first.scorerVersion,
      ...tally(group),
      perCase: perCase(group),
    })
  }

  return found.toSorted(
    (a, b) =>
      a.variantId.localeCompare(b.variantId) ||
      a.scorerId.localeCompare(b.scorerId) ||
      a.scorerVersion - b.scorerVersion,
  )
}

interface Tally {
  readonly cases: number
  readonly trials: number
  readonly scored: number
  readonly errored: number
  readonly judged: number
  readonly passed: number
  readonly mean?: number
  readonly min?: number
  readonly max?: number
  readonly stdDev?: number
}

function tally(group: readonly ScoreRecord[]): Tally {
  const summed = sum(group)
  const cases = new Set(group.map((record) => record.caseRef ?? '')).size
  const spread = summed.variance
  return {
    cases,
    trials: group.length,
    scored: summed.scored,
    errored: summed.errored,
    judged: summed.judged,
    passed: summed.passed,
    ...(summed.mean === undefined ? {} : { mean: summed.mean }),
    ...(summed.min === undefined ? {} : { min: summed.min }),
    ...(summed.max === undefined ? {} : { max: summed.max }),
    ...(spread === undefined ? {} : { stdDev: Math.sqrt(spread) }),
  }
}

function perCase(group: readonly ScoreRecord[]): readonly CaseDistribution[] {
  const byCase = new Map<string, ScoreRecord[]>()
  for (const record of group) {
    const caseRef = record.caseRef ?? ''
    const held = byCase.get(caseRef)
    if (held === undefined) byCase.set(caseRef, [record])
    else held.push(record)
  }

  const found: CaseDistribution[] = []
  for (const [caseRef, rows] of byCase) {
    const summed = sum(rows)
    found.push({
      caseRef,
      trials: rows.length,
      scored: summed.scored,
      errored: summed.errored,
      judged: summed.judged,
      passed: summed.passed,
      ...(summed.mean === undefined ? {} : { mean: summed.mean }),
      ...(summed.min === undefined ? {} : { min: summed.min }),
      ...(summed.max === undefined ? {} : { max: summed.max }),
      ...(summed.variance === undefined ? {} : { variance: summed.variance }),
    })
  }
  return found.toSorted((a, b) => a.caseRef.localeCompare(b.caseRef))
}

interface Summed {
  readonly scored: number
  readonly errored: number
  readonly judged: number
  readonly passed: number
  readonly mean?: number
  readonly min?: number
  readonly max?: number
  readonly variance?: number
}

/**
 * The counts and the spread over one set of rows.
 *
 * A scorer that threw is counted and left out of every number, the same as
 * `summarize` does it: an average must not read a broken scorer as a run that
 * scored nothing. The variance is the population one over the rows that are
 * here, because these rows are the whole sample rather than a draw from a larger
 * one — and it needs two of them to mean anything.
 */
function sum(rows: readonly ScoreRecord[]): Summed {
  const values: number[] = []
  let errored = 0
  let judged = 0
  let passed = 0
  for (const row of rows) {
    if (row.outcome.state === 'failed') {
      errored += 1
      continue
    }
    values.push(row.outcome.value)
    if (row.outcome.passed !== undefined) {
      judged += 1
      if (row.outcome.passed) passed += 1
    }
  }

  const scored = values.length
  if (scored === 0) return { scored, errored, judged, passed }
  const mean = values.reduce((left, right) => left + right, 0) / scored
  const variance =
    scored < 2
      ? undefined
      : values.reduce((total, value) => total + (value - mean) ** 2, 0) / scored
  return {
    scored,
    errored,
    judged,
    passed,
    mean,
    min: Math.min(...values),
    max: Math.max(...values),
    ...(variance === undefined ? {} : { variance }),
  }
}

function matches(record: ScoreRecord, experimentRef: string, query: DistributionQuery): boolean {
  if (record.experimentRef !== experimentRef) return false
  if (query.reader !== undefined && record.reader !== query.reader) return false
  if (query.scorerId !== undefined && record.scorerId !== query.scorerId) return false
  if (query.variantId !== undefined && record.variantId !== query.variantId) return false
  if (query.includeSubRuns !== true && record.parentRunId !== undefined) return false
  return true
}

/** Length-prefixed, like `streamKey`, so no id can be built to collide with another. */
function key(left: string, right: string): string {
  return `${left.length}:${left}/${right}`
}
