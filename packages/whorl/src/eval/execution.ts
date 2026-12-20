/**
 * What one run of an experiment did: the trials it launched, the seeds it minted,
 * and how each variant ended.
 *
 * A declaration says what an experiment is; this says what happened when it ran.
 * The two are separate rows because a declaration is immutable and an execution
 * is not — it starts as `running` and is written again when it stops.
 *
 * **The state on a variant is the whole point of this file.** A variant given up
 * on after three failures and a variant that ran everything and scored zero
 * produce score rows that look alike, and a variant that was abandoned is
 * characterized by runs that never started — for which there is no event, because
 * nothing happened. So it cannot be read back off the log or off the scores at
 * any price. The runner writes it here or it is lost.
 *
 * **`experimentRef` names this row, not the declaration.** Two runs of one
 * declaration are two executions with two refs, so "what has this cost so far"
 * selects exactly the runs one ceiling governs. Pooling two executions is a join
 * anybody can do; splitting a pooled ref afterwards is not possible at all.
 */

import type { ConversationId, RunId, TenantId } from '../events/index.js'
import type { CaseId, DatasetId } from './case.js'
import type { ExperimentId } from './experiment.js'

/**
 * One trial's coordinates. Unique within an execution, and what makes a trial re-runnable.
 *
 * @stable
 */
export interface TrialAddress {
  readonly experimentRef: string
  readonly variantId: string
  readonly caseRef: CaseId
  /** Counts from 0. Already on `run.started`, so a score row carries it too. */
  readonly trialIndex: number
}

/**
 * One trial, after it ran.
 *
 * **Nothing in this build reads `rngSeed`.** No assembly policy samples, no
 * renderer or adapter takes a seed, and the one provider adapter here sends none
 * — so two trials with different seeds differ in nothing but the model's own
 * unseeded sampling. It is recorded because a trial is a sample and a sample
 * wants a name, and because the day something does read entropy the trials
 * already have one. It is deliberately not written onto the run's recipe: an
 * entropy field on a permanent record that no entropy source reads would tell
 * every future reader these runs were seeded and reproducible, and they are not.
 *
 * What a recorded trial does buy is re-execution: the coordinates plus the
 * declaration they were resolved from are enough to run this exact trial again.
 * That draws a fresh sample under the same declared configuration. It is not
 * reproduction, and nothing here can offer that while the model is live.
 *
 * @stable
 */
export interface TrialRecord extends TrialAddress {
  readonly rngSeed: string
  /** `completed` is the only one fail-fast does not count against the variant. */
  readonly state: 'completed' | 'failed' | 'suspended'
  /**
   * The run this trial launched.
   *
   * Named before the run starts, so it is here even when the trial threw and
   * nothing was ever written under it. That is what lets the meter be pointed at
   * the stream: a trial that spent money and then threw would otherwise leave
   * spend nothing ever reads.
   */
  readonly runId: RunId
  /** The eval conversation this trial ran in. One per trial, never shared. */
  readonly conversationId: ConversationId
  readonly startedAt: number
  readonly endedAt: number
  readonly failure?: { readonly code: string; readonly message: string }
}

/**
 * A case in the pinned membership that no variant could run.
 *
 * @stable
 */
export interface SkippedCase {
  readonly caseRef: CaseId
  readonly code: string
  readonly message: string
}

/**
 * How a variant ended.
 *
 * Only `completed` means every planned execution ran, and only `completed` is a
 * fair result to put beside another variant's.
 *
 * @stable
 */
export type VariantState =
  /** Every planned execution ran. */
  | 'completed'
  /** Its first executions all failed, so the rest were not run. */
  | 'abandoned'
  /**
   * The experiment stopped — at its ceiling, or because it was asked to — with
   * executions of this variant still to run. A variant whose last planned trial
   * was the one that took the experiment over is `completed` instead: it covered
   * what it set out to, and why the experiment ended is not about it.
   */
  | 'ceiling-truncated'
  /**
   * Its configuration cannot run this dataset: a catalog id nothing holds, a
   * miss-policy override for a tool it does not offer, or slot declarations that
   * cannot hold what a case carries. Whatever ran before the refusal is on the
   * log, and it still did not cover the dataset.
   */
  | 'refused'
  /** The experiment ended before this variant started. */
  | 'not-run'

/**
 * How one variant of an experiment ended, with its planned and finished runs.
 *
 * @stable
 */
export interface VariantOutcome {
  readonly variantId: string
  /** From the declaration. For a human. */
  readonly label?: string
  readonly state: VariantState
  /** Cases times trials, over the cases that survived the pre-pass. */
  readonly plannedExecutions: number
  readonly attemptedExecutions: number
  readonly completedExecutions: number
  /** Distinct cases that got at least one execution. */
  readonly casesTouched: number
  /** On `abandoned` and `refused`: the code, and what went wrong. */
  readonly reason?: { readonly code: string; readonly message: string }
}

/**
 * What the meter said the last time the runner asked.
 *
 * Read from the metrics projection through the existing `experimentRef` query.
 * There is no second cost accounting here and there must not be one: every eval
 * model call is already a run's own metered event.
 *
 * It is harness spend only. What host code spent on outside services during
 * the experiment never reaches the log, so it is not in these figures.
 *
 * @stable
 */
export interface ExecutionSpend {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  /** The four above added up, which is what a token ceiling is compared against. */
  readonly totalTokens: number
  /** Absent when nothing could be priced. A host with no price sheet gets no cost at all. */
  readonly cost?: { readonly currency: string; readonly amount: number }
  /** Rows carrying spend nobody could price. Above zero and a money ceiling cannot be enforced. */
  readonly unpriced: number
  /**
   * Requests whose process died, closed by recovery, that nobody could put a
   * number on. Above zero and no ceiling can be enforced. Absent means none.
   */
  readonly unmetered?: number
}

/**
 * Where an experiment's run stands.
 *
 * @stable
 */
export type ExecutionState =
  | 'running'
  /** Every variant reached a state of its own, whatever that state was. */
  | 'completed'
  /** The spend ceiling was reached. What had already run is on the log and scored. */
  | 'ceiling-reached'
  /**
   * The ceiling could not be read, so it could not be enforced. That is the same
   * condition as never having declared one, and it stops the experiment for the
   * same reason a missing ceiling refuses to start it.
   */
  | 'ceiling-unenforceable'
  /**
   * It stopped without finishing: the caller aborted it, or something the runner
   * needed threw and the error went on to the caller. The reason says which.
   */
  | 'stopped'

/**
 * One run of an experiment: which declaration it ran, how far it got, and each
 * variant's outcome.
 *
 * @stable
 */
export interface ExperimentExecution {
  /** Minted here, and what lands on every one of this execution's runs as `experimentRef`. */
  readonly experimentRef: string
  readonly experimentId: ExperimentId
  readonly tenantId: TenantId
  /** Which version of the declaration this ran. Declarations are immutable, so this pins it exactly. */
  readonly declarationVersion: number
  readonly datasetId: DatasetId
  readonly datasetVersion: number
  /**
   * The scorer ids the declaration named.
   *
   * Here so a reader comparing this against the scorer ids in the results can
   * see that a declared scorer produced nothing, rather than reading its absence
   * as a scorer that had nothing to say.
   */
  readonly scorers: readonly string[]
  /** The cases every variant ran, in order. The same set for all of them. */
  readonly cases: readonly CaseId[]
  /** Cases in the pinned membership that no variant could run, and why. */
  readonly skippedCases: readonly SkippedCase[]
  readonly trials: number
  readonly startedAt: number
  readonly endedAt?: number
  readonly state: ExecutionState
  /** Why it ended the way it did. Absent on `completed`. */
  readonly reason?: { readonly code: string; readonly message: string }
  readonly variants: readonly VariantOutcome[]
  readonly trialRecords: readonly TrialRecord[]
  /** The last reading taken. Absent when nothing was ever read. */
  readonly spend?: ExecutionSpend
}

/**
 * Where executions go.
 *
 * Separate from the declaration store because the two rows have opposite rules:
 * a declaration is written once and never changed, and an execution is written
 * when it starts and again when it stops. Keyed on `experimentRef`, so writing
 * one twice leaves one row.
 *
 * Not a projection, and never registered with the deletion gate — for the same
 * reason the dataset and declaration stores are not. A reader that holds a
 * person's erasure until it has caught up should be a reader that keeps what it
 * read, and this store's rows are configuration and bookkeeping.
 *
 * @stable
 */
export interface ExecutionStore {
  record(execution: ExperimentExecution): Promise<void>
  execution(experimentRef: string): Promise<ExperimentExecution | undefined>
  /** Every execution of one experiment, oldest first. */
  executions(experimentId: ExperimentId): Promise<readonly ExperimentExecution[]>
}

/**
 * An execution store that keeps everything in memory.
 *
 * For tests. A row here says which variants were abandoned, and that is exactly
 * the fact nothing else can reconstruct — so a real suite wants a store that
 * survives the process.
 *
 * @stable
 */
export class MemoryExecutionStore implements ExecutionStore {
  readonly #executions = new Map<string, ExperimentExecution>()

  record(execution: ExperimentExecution): Promise<void> {
    this.#executions.set(execution.experimentRef, execution)
    return Promise.resolve()
  }

  execution(experimentRef: string): Promise<ExperimentExecution | undefined> {
    return Promise.resolve(this.#executions.get(experimentRef))
  }

  executions(experimentId: ExperimentId): Promise<readonly ExperimentExecution[]> {
    const found = [...this.#executions.values()].filter((one) => one.experimentId === experimentId)
    return Promise.resolve(found.toSorted((a, b) => a.startedAt - b.startedAt))
  }
}
