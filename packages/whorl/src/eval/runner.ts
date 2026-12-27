/**
 * The runner: a dataset times variants times trials, one replay at a time.
 *
 * Every execution goes through the same `replayCase` every other case-driven
 * replay goes through, and comes out as an ordinary eval run with its own
 * stream. The only thing the runner adds is which case, which variant, and which
 * trial — three fields that were already on `run.started`, so nothing downstream
 * learns a new shape and the score rows come out grouped by variant for free.
 *
 * **Trial-major, one variant at a time**: every case at trial 0, then every case
 * at trial 1. Two reasons, and both matter. The first executions of a variant
 * then span different cases, so "the first three failed" is evidence about the
 * variant rather than about one bad case. And no case is run a second time
 * before every case has been run once, so an experiment cut short at its ceiling
 * produced a thin distribution over as much of the dataset as it reached,
 * instead of a complete answer for the first two cases and nothing for the rest.
 *
 * **One trial at a time, and the ceiling is checked between them.** Nothing runs
 * in parallel, so the most an experiment can overshoot its ceiling is one run —
 * the one already in flight when the reading came back over. Aborting that one
 * mid-flight would leave a truncated run whose spend is just as real and whose
 * score is noise, which is worse than one run of overshoot.
 *
 * **The spend reading waits for the meter rather than hoping.** Metrics is a
 * projection with a checkpoint, so a reading taken the moment a run ends can
 * trail the run — and a lagging reader *undercounts*, which means continuing
 * past the ceiling rather than stopping early. The runner is the writer, so it
 * knows the position it wrote: it reads the run stream's tail and waits for the
 * metrics projection to have folded and checkpointed through it before asking
 * what has been spent. That turns "probably caught up" into a fact.
 *
 * **The runner names each run before starting it.** The meter only folds the
 * streams it is pointed at, and the runner follows no conversation of its own —
 * the wait before each reading is the only thing here that points the meter at a
 * trial's stream. So a trial that made model calls and then threw on its way out
 * would otherwise leave a stream this runner never asked the meter to read: real
 * spend, on disk, outside every reading it takes. Minting the id up front means
 * every trial has a stream to name, whether or not anything was written under
 * it.
 *
 * **A request whose process died counts once recovery has closed it.** The
 * request is on disk before it goes out, and `recoverRuns` closes
 * it on the next start. The meter then reports it as `unmetered`, and any
 * unmetered spend makes the ceiling unenforceable, because the provider may
 * have billed it in full and no number says how much.
 *
 * **Spend whorl cannot see is the host's to count, and the host is asked.**
 * Host code that runs during a trial, such as a tool's own model call, a slot
 * resolver or a scorer, can call a paid service whorl never sees. Whorl stores
 * only what the harness observes, so the runner cannot total that spend
 * itself. A host that wants it counted passes `spend.beforeTrial`, and the
 * runner asks it before every trial whether to go on, handing it the harness
 * spend so far. The host answers from its own records and whorl's. Without the
 * hook, the ceiling counts the model calls whorl made and nothing else.
 *
 * **A trial's sub-runs are waited on too.** A sub-run, such as a summary, has
 * a stream of its own and carries no eval block. After the wait on the trial's
 * stream, the runner finds every sub-run under the trial's run and waits for
 * the meter to reach the end of each one. The totals query then follows
 * `parentRunId` from each trial to add their rows. The runner looks for
 * sub-runs once, when the trial has ended, so one that host code starts or
 * keeps writing after that is outside the reading.
 */

import type { CommandContext, SecretHashKey } from '../conversation/index.js'
import { conversationId as toConversationId, runId as toRunId, ulid } from '../events/index.js'
import { type LogNotifier, type StorageDriver, type StreamId } from '../log/index.js'
import { streamTail } from '../log/gate.js'
import type { RenderedSlot, TransientSink } from '../run/index.js'
import type { CaseId, EvalCase } from './case.js'
import type { DatasetStore } from './dataset-store.js'
import type {
  ExecutionSpend,
  ExecutionState,
  ExecutionStore,
  ExperimentExecution,
  SkippedCase,
  TrialAddress,
  TrialRecord,
  VariantOutcome,
  VariantState,
} from './execution.js'
import {
  configFor,
  ExperimentError,
  variantsOf,
  type ExperimentDeclaration,
  type SpendCeiling,
} from './experiment.js'
import { subRunsOf } from './fixtures.js'
import { checkSeedable, replayCase } from './replay-case.js'
import { ReplayError } from './replay.js'
import type { AnyScorer } from './scorer.js'
import {
  checkSpecsAgainstTools,
  VariantError,
  type Variant,
  type VariantCatalog,
  type VariantConfig,
} from './variant.js'

/**
 * What the runner needs from a metrics store: the totals query that already
 * exists, narrowed to the two fields it passes.
 *
 * Narrow on purpose. `MemoryMetricsStore`, `SqliteMetricsStore` and
 * `PostgresMetricsStore` all satisfy this as they stand, and the eval package
 * takes no dependency on the metrics one to ask a question metrics already
 * answers. The answer may come back as a promise, because a store over a
 * network database cannot answer any other way.
 *
 * @stable
 */
export interface SpendReader {
  totals(query: {
    readonly reader?: string
    readonly experimentRef?: string
  }): SpendTotals | Promise<SpendTotals>
}

/**
 * The fields of a metrics total a ceiling is read from.
 *
 * @stable
 */
export interface SpendTotals {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly cost?: { readonly currency: string; readonly amount: number }
  readonly unpriced: number
  /** Optional, so a store written before it existed still fits. Absent means none. */
  readonly unmetered?: number
}

/**
 * A projection the runner waits on, satisfied by any `Projection`.
 *
 * `waitFor` is the whole reason this is here: it resolves once the projection
 * has folded *and checkpointed* the stream through a position, which is what
 * lets a reading be exact instead of optimistic.
 *
 * @stable
 */
export interface WaitingProjection {
  readonly reader: string
  waitFor(stream: StreamId, seq: number): Promise<void>
}

/**
 * What the runner tells the host before each trial.
 *
 * `spend` is the last harness reading, the same total the ceiling is checked
 * against. It is absent before the first trial, because nothing has been read
 * yet.
 *
 * @stable
 */
export interface HostSpendQuestion {
  readonly declaration: ExperimentDeclaration
  readonly experimentRef: string
  /** The trial about to run. */
  readonly trial: TrialAddress
  readonly spend?: ExecutionSpend
}

/**
 * The host's answer: go on, or stop and say what was spent.
 *
 * `spent` is written into the execution's stop reason as it stands, so it
 * should read on its own, for example "4.20 USD across model and search calls
 * against a ceiling of 4". Whorl keeps no number of its own for it.
 *
 * @stable
 */
export type HostSpendAnswer =
  | { readonly proceed: true }
  | { readonly proceed: false; readonly spent: string }

/**
 * What running an experiment needs: the stores, the declaration, the baseline
 * configuration and the spend ceiling.
 *
 * @stable
 */
export interface ExperimentRunRequest {
  readonly driver: StorageDriver
  readonly datasets: DatasetStore
  /** Where the execution row goes. Written when it starts and again when it stops. */
  readonly executions: ExecutionStore
  readonly declaration: ExperimentDeclaration
  /** The configuration every variant is a delta over: the runner's own defaults. */
  readonly base: VariantConfig
  /**
   * The code a variant may name by id: adapters, renderers, policies,
   * estimators, resolvers and per-step settings functions.
   */
  readonly catalog?: VariantCatalog
  /**
   * The scorers the host's scoring projection is running.
   *
   * Every id the declaration names has to be in here, or the experiment is
   * refused before anything runs. Nothing here scores anything: scoring is a
   * projection over the log, and this is the check that the ids in a declaration
   * mean something in this build.
   */
  readonly scorers: readonly AnyScorer[]
  readonly secretHashKey: SecretHashKey
  /** Who the trials run as. `causedBy` is set per run by the driver. */
  readonly context: Omit<CommandContext, 'causedBy'>
  /**
   * How the ceiling is read: a metrics store to total, and the projection
   * filling it.
   *
   * Point the projection at a reader name of its own rather than at the one
   * production metrics uses. A reader the runner waits on should be one nothing
   * else is holding up, and a reader over eval conversations has no business in
   * the register that gates deletion.
   */
  readonly spend: {
    readonly totals: SpendReader
    readonly metrics: WaitingProjection
    /**
     * Asked before every trial whether the experiment may go on.
     *
     * Optional. A host passes it when code running inside a trial spends money
     * whorl cannot see, such as a tool that calls its own model or a scorer that
     * calls a paid service. The host adds that spend from its own records to the
     * harness spend it is handed and decides. A `proceed: false` answer stops
     * the experiment as `ceiling-reached`. A throw or a rejected promise stops
     * it as `ceiling-unenforceable`, because a ceiling nobody can read cannot be
     * enforced.
     */
    readonly beforeTrial?: (
      question: HostSpendQuestion,
    ) => HostSpendAnswer | Promise<HostSpendAnswer>
  }
  /**
   * The scoring projection, waited on after every trial when it is given.
   *
   * Optional, and what it buys is that a results query run the moment this
   * returns sees every row. Without it the scores arrive when they arrive.
   */
  readonly scoring?: WaitingProjection
  /** Injectable so a test can pin it. Defaults to a fresh minted id. */
  readonly experimentRef?: string
  /** Where one trial's eval conversation goes. Defaults to a name built from the trial's coordinates. */
  readonly conversationFor?: (trial: TrialAddress) => string
  /** Injectable so a test gets predictable seeds. Defaults to a fresh minted id per trial. */
  readonly seedFor?: (trial: TrialAddress) => string
  /** Injectable so tests get deterministic timestamps. Defaults to `Date.now`. */
  readonly now?: () => number
  readonly notifier?: LogNotifier
  readonly sink?: TransientSink
  /**
   * Stops the experiment, and reaches the run in flight as well.
   *
   * So a trial can be cut part way through, and the run it leaves behind is
   * billed for and scores as noise. That is the price of an abort that takes
   * effect while a model call is outstanding, and it is why a trial cut this way
   * is never counted towards giving up on a variant.
   */
  readonly signal?: AbortSignal
  /** Called as each trial lands, for a host that wants progress. */
  readonly onTrial?: (trial: TrialRecord) => void
}

/**
 * Runs one experiment and returns what it did.
 *
 * Throws only for the four things that make the experiment meaningless before it
 * starts: a scorer id nothing answers to, a dataset this store does not hold, a
 * dataset version above the one it has reached, and a dataset with no runnable
 * case in it. All four are settled before the first row is written, so a throw
 * from here leaves no execution behind — nothing ran, so there is nothing to
 * record.
 *
 * Everything else — a refused variant, an abandoned one, a ceiling reached — is
 * a state on the returned execution, because those all leave runs on the log
 * that somebody will want to read. A throw part way through is one of those too:
 * the row goes in before the error leaves.
 *
 * @stable
 */
export async function runExperiment(request: ExperimentRunRequest): Promise<ExperimentExecution> {
  const { declaration } = request
  const now = request.now ?? Date.now
  const experimentRef = request.experimentRef ?? `exr_${ulid(now())}`
  const seedFor = request.seedFor ?? (() => ulid(now()))
  const conversationFor = request.conversationFor ?? defaultConversationFor

  checkScorers(declaration, request.scorers)

  // Configurations first, then the cases. Every refusal a configuration can
  // carry — an id the catalog does not hold, an override for a tool it does not
  // offer, slot declarations that cannot hold what a case carries — is settled
  // before the first run this way, and the last of the three needs the cases in
  // hand.
  const variants = variantsOf(declaration)
  const configs = new Map<string, VariantConfig>()
  const refusals = new Map<string, { code: string; message: string }>()
  for (const variant of variants) {
    const resolved = resolveConfig(request, variant)
    if ('reason' in resolved) refusals.set(variant.variantId, resolved.reason)
    else configs.set(variant.variantId, resolved.config)
  }

  const { cases, skipped } = await runnableCases(request, configs, refusals)
  if (cases.length === 0) {
    throw new ExperimentError(
      'no-runnable-cases',
      `dataset ${declaration.datasetId} at version ${declaration.datasetVersion} holds no case` +
        ` this experiment can run`,
      skipped.map((one) => `${one.caseRef}: ${one.message}`),
    )
  }

  const planned = cases.length * declaration.trials
  const outcomes = new Map<string, VariantOutcome>(
    variants.map((variant) => [variant.variantId, blank(variant, 'not-run', planned)]),
  )

  const startedAt = now()
  const write = async (
    state: ExecutionState,
    trials: readonly TrialRecord[],
    spend: ExecutionSpend | undefined,
    reason?: { code: string; message: string },
    endedAt?: number,
  ): Promise<ExperimentExecution> => {
    const execution: ExperimentExecution = {
      experimentRef,
      experimentId: declaration.experimentId,
      tenantId: declaration.tenantId,
      declarationVersion: declaration.version,
      datasetId: declaration.datasetId,
      datasetVersion: declaration.datasetVersion,
      scorers: declaration.scorers,
      cases,
      skippedCases: skipped,
      trials: declaration.trials,
      startedAt,
      ...(endedAt === undefined ? {} : { endedAt }),
      state,
      ...(reason === undefined ? {} : { reason }),
      variants: variants.map(
        (variant) => outcomes.get(variant.variantId) ?? blank(variant, 'not-run', planned),
      ),
      trialRecords: [...trials],
      ...(spend === undefined ? {} : { spend }),
    }
    await request.executions.record(execution)
    return execution
  }

  const trials: TrialRecord[] = []
  let spend: ExecutionSpend | undefined
  await write('running', trials, spend)

  let stop: { state: ExecutionState; reason: { code: string; message: string } } | undefined

  try {
    for (const variant of variants) {
      if (stop !== undefined) break

      const refusal = refusals.get(variant.variantId)
      const config = configs.get(variant.variantId)
      if (refusal !== undefined || config === undefined) {
        outcomes.set(variant.variantId, {
          ...blank(variant, 'refused', planned),
          ...(refusal === undefined ? {} : { reason: refusal }),
        })
        continue
      }

      // One variant at a time. Running two in parallel would put two runs' spend
      // past the ceiling between readings instead of one.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const walked = await walkVariant({
        request,
        variant,
        config,
        cases,
        experimentRef,
        seedFor,
        conversationFor,
        now,
        onTrial: (trial) => {
          trials.push(trial)
          request.onTrial?.(trial)
        },
        readSpend: async (trial) => {
          const reading = await readSpend(request, experimentRef, trial)
          if (reading.spend !== undefined) spend = reading.spend
          return reading
        },
        askHost: async (trial) => await askHost(request, experimentRef, trial, spend),
      })
      outcomes.set(variant.variantId, walked.outcome)
      if (walked.stop !== undefined) stop = walked.stop
    }
  } catch (error) {
    // Whatever the walk got through is written before this leaves. A variant
    // given up on is characterized by runs that never started, so nothing else
    // holds that fact — and a row left saying `running` would say an experiment
    // that stopped hours ago is still going.
    try {
      await write(
        'stopped',
        trials,
        spend,
        { code: 'runner-failed', message: messageOf(error) },
        now(),
      )
    } catch {
      // The caller's error is the one worth having, so a store that cannot take
      // the row does not replace it.
    }
    throw error
  }

  const state = stop?.state ?? 'completed'
  // Every variant the walk did not reach keeps `not-run`; the one it was part
  // way through is already marked truncated by the walk itself.
  return await write(state, trials, spend, stop?.reason, now())
}

/** A variant with nothing run yet, which is also what a variant the walk never reached keeps. */
function blank(variant: Variant, state: VariantState, planned: number): VariantOutcome {
  return {
    variantId: variant.variantId,
    ...(variant.label === undefined ? {} : { label: variant.label }),
    state,
    plannedExecutions: planned,
    attemptedExecutions: 0,
    completedExecutions: 0,
    casesTouched: 0,
  }
}

/** Every declared scorer id has to name a scorer this process holds. */
function checkScorers(declaration: ExperimentDeclaration, scorers: readonly AnyScorer[]): void {
  const held = new Set(scorers.map((one) => one.id))
  const missing = declaration.scorers.filter((id) => !held.has(id))
  if (missing.length > 0) {
    throw new ExperimentError(
      'unknown-scorer',
      `experiment ${declaration.experimentId} names scorer(s) this process does not have:` +
        ` ${missing.join(', ')}`,
      missing,
    )
  }
}

/**
 * The cases every variant will run, settled once before the walk.
 *
 * A case the pinned membership names and no variant could run — tombstoned since
 * the version was pinned, holding no copies, carrying no transcript, or one
 * whose recording moved its slot block mid-run — is dropped here rather than
 * refused inside the walk. It would fail identically for every variant, and
 * refusing a variant on it would hand each variant a different case set: variant
 * A's mean would then be over different cases from variant B's, with nothing
 * saying so, which is the one thing a cross-variant comparison cannot survive.
 * Dropped here, every variant gets the same set and one list says what was left
 * out.
 *
 * A case each variant reads differently is settled here too, and this is the
 * only place it can be. Whether a case's slot content fits a run's declarations
 * depends on both, so it is neither a fact about the case nor a fact about the
 * configuration alone — and finding out during the walk would refuse a variant
 * half way through a dataset it had already been paid for. Checked while the
 * case is in hand, because keeping every case's slot content until the walk
 * needed it would hold a second copy of the dataset in memory. A variant that
 * fails it is added to `refusals` on the way past.
 */
async function runnableCases(
  request: ExperimentRunRequest,
  configs: ReadonlyMap<string, VariantConfig>,
  refusals: Map<string, { code: string; message: string }>,
): Promise<{ cases: readonly CaseId[]; skipped: readonly SkippedCase[] }> {
  const { declaration } = request
  await checkDatasetVersion(request)
  const members = await request.datasets.members(declaration.datasetId, declaration.datasetVersion)
  const cases: CaseId[] = []
  const skipped: SkippedCase[] = []
  for (const caseId of members) {
    // One at a time: the store is asked for each case by id, and a dataset has
    // few enough that paging them in parallel buys nothing.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const found = await request.datasets.case(caseId)
    const refusal = unrunnable(caseId, found, declaration)
    if (refusal !== undefined) {
      skipped.push(refusal)
      continue
    }
    cases.push(caseId)
    for (const [variantId, config] of configs) {
      if (refusals.has(variantId)) continue
      const unseedable = unseedableBy(caseId, found?.content?.slots ?? [], config)
      if (unseedable !== undefined) refusals.set(variantId, unseedable)
    }
  }
  return { cases, skipped }
}

/**
 * A pinned version above the one the dataset has reached is refused.
 *
 * Membership is worked out by interval, so asking for a version that does not
 * exist yet answers with today's members rather than with nothing — and the
 * execution would then record a membership no run ever saw. That is the one
 * number about an experiment that cannot be approximately right.
 */
async function checkDatasetVersion(request: ExperimentRunRequest): Promise<void> {
  const { declaration } = request
  const dataset = await request.datasets.dataset(declaration.datasetId)
  if (dataset === undefined) {
    throw new ExperimentError(
      'unknown-dataset',
      `this store holds no dataset ${declaration.datasetId}`,
    )
  }
  if (dataset.version < declaration.datasetVersion) {
    throw new ExperimentError(
      'unknown-dataset-version',
      `this experiment pins dataset ${declaration.datasetId} at version` +
        ` ${declaration.datasetVersion} and the dataset has only reached ${dataset.version}, so` +
        ` the membership it names does not exist`,
    )
  }
}

/**
 * Whether one case carries slot content a variant's declarations cannot hold.
 *
 * The same check the replay itself makes, over the same content, so what it says
 * here is what the run would have said — only before the money rather than in
 * the middle of it.
 */
function unseedableBy(
  caseId: CaseId,
  slots: readonly RenderedSlot[],
  config: VariantConfig,
): { code: string; message: string } | undefined {
  try {
    checkSeedable(slots, config.slots?.declarations ?? [])
    return undefined
  } catch (error) {
    if (error instanceof ReplayError) {
      return { code: error.code, message: `case ${caseId}: ${error.message}` }
    }
    throw error
  }
}

function unrunnable(
  caseId: CaseId,
  found: EvalCase | undefined,
  declaration: ExperimentDeclaration,
): SkippedCase | undefined {
  if (found === undefined) {
    return { caseRef: caseId, code: 'unknown-case', message: 'the store holds no such case' }
  }
  if (found.tombstone !== undefined) {
    return {
      caseRef: caseId,
      code: 'case-tombstoned',
      message: `its copies were destroyed on ${found.tombstone.tombstonedAt}`,
    }
  }
  if (found.content === undefined) {
    return { caseRef: caseId, code: 'case-has-no-content', message: 'it holds no copies to run' }
  }
  if (found.content.transcript.length === 0) {
    return {
      caseRef: caseId,
      code: 'empty-case-transcript',
      message: 'it carries no transcript, so there is no head to assemble against',
    }
  }
  if (found.content.slotsChangedMidRun) {
    return {
      caseRef: caseId,
      code: 'slots-changed-mid-run',
      message: 'the run it came from rewrote its slot block after the first step',
    }
  }
  if (found.tenantId !== declaration.tenantId) {
    return {
      caseRef: caseId,
      code: 'cross-tenant-case',
      message: `it belongs to another tenant, so this experiment may not run it`,
    }
  }
  return undefined
}

/**
 * A variant's configuration, or why it has none.
 *
 * Both refusals here are facts about the declaration rather than about any run,
 * so they are settled before the variant's first trial: an id the catalog does
 * not hold, and a miss-policy override for a tool this configuration does not
 * offer or whose effect forbids it.
 */
function resolveConfig(
  request: ExperimentRunRequest,
  variant: Variant,
): { config: VariantConfig } | { reason: { code: string; message: string } } {
  let config: VariantConfig
  try {
    config = configFor(request.base, request.declaration, variant, request.catalog)
  } catch (error) {
    if (error instanceof VariantError)
      return { reason: { code: error.code, message: error.message } }
    throw error
  }
  const issues = checkSpecsAgainstTools(config)
  if (issues.length > 0) {
    return { reason: { code: 'invalid-specs', message: issues.join('; ') } }
  }
  return { config }
}

interface WalkInput {
  readonly request: ExperimentRunRequest
  readonly variant: Variant
  readonly config: VariantConfig
  readonly cases: readonly CaseId[]
  readonly experimentRef: string
  readonly seedFor: (trial: TrialAddress) => string
  readonly conversationFor: (trial: TrialAddress) => string
  readonly now: () => number
  readonly onTrial: (trial: TrialRecord) => void
  readonly readSpend: (trial: TrialRecord) => Promise<SpendReading>
  /** Undefined means go on: either the host said so or it passed no hook. */
  readonly askHost: (
    trial: TrialAddress,
  ) => Promise<{ state: ExecutionState; reason: { code: string; message: string } } | undefined>
}

interface WalkResult {
  readonly outcome: VariantOutcome
  /** Set when the experiment must not start another variant. */
  readonly stop?: { state: ExecutionState; reason: { code: string; message: string } }
}

/**
 * One variant, trial-major over the cases.
 *
 * Fail-fast counts from this variant's very first execution and is disarmed for
 * good by the first one that completes. So it says "the first N all failed",
 * which is a broken configuration, and never "N in a row failed later on", which
 * is a run of bad luck the experiment was built to measure.
 *
 * Two more things it never says. A variant that ran every execution it planned
 * is never given up on, because there was nothing left to skip — it failed
 * everything and covered the dataset, which is a result rather than a variant
 * nobody measured. And a trial the caller aborted is not counted, because the
 * caller ended that one and it says nothing about the configuration.
 *
 * The reason names the codes the failures carried, so a variant nothing could
 * assemble reads apart from one that met a driver which was down.
 */
async function walkVariant(input: WalkInput): Promise<WalkResult> {
  const { declaration } = input.request
  const planned = input.cases.length * declaration.trials
  const touched = new Set<CaseId>()
  let attempted = 0
  let completed = 0
  // The failures since this variant started. The first execution that completes
  // takes fail-fast off for good, so this is only ever "the first N failed".
  let failuresFromStart = 0
  const failureCodes = new Set<string>()
  let armed = true

  for (let trialIndex = 0; trialIndex < declaration.trials; trialIndex += 1) {
    for (const caseRef of input.cases) {
      const address: TrialAddress = {
        experimentRef: input.experimentRef,
        variantId: input.variant.variantId,
        caseRef,
        trialIndex,
      }

      if (isAborted(input.request.signal)) {
        return cutShort(input, planned, attempted, completed, touched.size, abortedStop())
      }

      // oxlint-disable-next-line eslint/no-await-in-loop -- the host is asked once per trial by design
      const hostStop = await input.askHost(address)
      if (hostStop !== undefined) {
        // A variant the host stopped before its first trial never ran, so it
        // reads as not run, the same as every variant after it.
        if (attempted === 0) {
          return { outcome: outcomeOf(input.variant, 'not-run', planned, 0, 0, 0), stop: hostStop }
        }
        return cutShort(input, planned, attempted, completed, touched.size, hostStop)
      }

      // oxlint-disable-next-line eslint/no-await-in-loop -- trials run one at a time on purpose
      const trial = await runTrial(input, address)
      if ('refusal' in trial) {
        return {
          outcome: {
            ...outcomeOf(input.variant, 'refused', planned, attempted, completed, touched.size),
            reason: trial.refusal,
          },
        }
      }

      attempted += 1
      touched.add(caseRef)
      if (trial.record.state === 'completed') {
        completed += 1
        armed = false
      } else if (armed) {
        failuresFromStart += 1
        failureCodes.add(trial.record.failure?.code ?? 'unknown')
      }
      input.onTrial(trial.record)

      // oxlint-disable-next-line eslint/no-await-in-loop -- the reading is per trial by design
      const reading = await input.readSpend(trial.record)

      // The signal reaches the run itself, so an abort lands part way through a
      // trial and that trial comes back failed. Counting it would let a caller
      // pressing stop write "this variant is broken" about a variant nobody
      // finished measuring.
      const aborted = isAborted(input.request.signal)

      if (
        !aborted &&
        armed &&
        declaration.failFastAfter > 0 &&
        failuresFromStart >= declaration.failFastAfter &&
        attempted < planned
      ) {
        return {
          outcome: {
            ...outcomeOf(input.variant, 'abandoned', planned, attempted, completed, touched.size),
            reason: {
              code: 'fail-fast',
              message:
                `its first ${failuresFromStart} execution(s) all failed, over` +
                ` ${touched.size} case(s), so the rest were not run:` +
                ` ${[...failureCodes].toSorted().join(', ')}`,
            },
          },
          // The experiment still ends if this same trial took it over its
          // ceiling. Both facts are kept: why the experiment stopped, and what
          // this variant was, which nothing else records.
          ...(reading.stop === undefined ? {} : { stop: reading.stop }),
        }
      }

      if (reading.stop !== undefined) {
        return cutShort(input, planned, attempted, completed, touched.size, reading.stop)
      }
      if (aborted) {
        return cutShort(input, planned, attempted, completed, touched.size, abortedStop())
      }
    }
  }

  return {
    outcome: outcomeOf(input.variant, 'completed', planned, attempted, completed, touched.size),
  }
}

/**
 * The experiment is ending, and this variant was the one running when it did.
 *
 * Whether the variant is comparable is a question about coverage and nothing
 * else. A variant whose last planned trial was also the one that took the
 * experiment over its ceiling ran everything it set out to run, so it is
 * `completed` — reading it as truncated would drop a fully covered variant out
 * of the comparison for a reason that has nothing to do with it. The experiment
 * still stops, because the ceiling is about the experiment.
 */
function cutShort(
  input: WalkInput,
  planned: number,
  attempted: number,
  completed: number,
  touched: number,
  stop: { state: ExecutionState; reason: { code: string; message: string } },
): WalkResult {
  if (attempted >= planned) {
    return {
      outcome: outcomeOf(input.variant, 'completed', planned, attempted, completed, touched),
      stop,
    }
  }
  return {
    outcome: {
      ...outcomeOf(input.variant, 'ceiling-truncated', planned, attempted, completed, touched),
      reason: stop.reason,
    },
    stop,
  }
}

/**
 * Asked through a function so the answer is taken fresh every time. A signal
 * read inline would be treated as the same answer it gave before the trial,
 * which is the one moment it can change.
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function abortedStop(): { state: ExecutionState; reason: { code: string; message: string } } {
  return {
    state: 'stopped',
    reason: { code: 'aborted', message: 'the caller aborted the experiment' },
  }
}

function outcomeOf(
  variant: Variant,
  state: VariantState,
  planned: number,
  attempted: number,
  completed: number,
  touched: number,
): VariantOutcome {
  return {
    variantId: variant.variantId,
    ...(variant.label === undefined ? {} : { label: variant.label }),
    state,
    plannedExecutions: planned,
    attemptedExecutions: attempted,
    completedExecutions: completed,
    casesTouched: touched,
  }
}

/**
 * One trial.
 *
 * A `ReplayError` here refuses the variant rather than counting as a failed
 * trial: nothing was written and nothing ran, so there is no measurement to
 * record. Almost nothing reaches this any more — the case-shaped refusals are
 * dropped before the walk and the configuration-shaped ones are settled before
 * the first run — so what is left is something that changed underneath the walk,
 * such as a case tombstoned by an erasure while it was running. Refusing the
 * variant is the conservative answer to that: carrying on would leave this
 * variant measured over a smaller set of cases than the others, with nothing
 * saying so.
 *
 * Everything else that ends without a completed run is a failed trial. A tool
 * call that missed its fixture is not one of them: that fails the call and not
 * the step, the model gets an error back, and whether it recovers is exactly
 * what an experiment is measuring.
 */
async function runTrial(
  input: WalkInput,
  address: TrialAddress,
): Promise<{ record: TrialRecord } | { refusal: { code: string; message: string } }> {
  const { request } = input
  const startedAt = input.now()
  const rngSeed = input.seedFor(address)
  const conversationId = toConversationId(input.conversationFor(address))
  // The run is named here rather than inside the turn, so a trial that throws
  // still says which stream it wrote. Without that the meter is never pointed at
  // the stream and the money it holds is outside every reading.
  const runId = toRunId(`run_${ulid(input.now())}`)
  const into = { tenantId: request.declaration.tenantId, conversationId }

  try {
    const outcome = await replayCase({
      ...input.config,
      driver: request.driver,
      store: request.datasets,
      caseId: address.caseRef,
      into,
      runId,
      secretHashKey: request.secretHashKey,
      context: request.context,
      eval: {
        experimentRef: address.experimentRef,
        variantId: address.variantId,
        trialIndex: address.trialIndex,
      },
      ...(request.now === undefined ? {} : { now: request.now }),
      ...(request.notifier === undefined ? {} : { notifier: request.notifier }),
      ...(request.sink === undefined ? {} : { sink: request.sink }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    })
    const { result } = outcome
    const base = {
      ...address,
      rngSeed,
      runId: result.runId,
      conversationId,
      startedAt,
      endedAt: input.now(),
    }
    if (result.status === 'completed') return { record: { ...base, state: 'completed' } }
    if (result.status === 'suspended') {
      return {
        record: {
          ...base,
          state: 'suspended',
          failure: {
            code: 'suspended',
            message: `the run stopped waiting on client-side tool call ${result.toolCallId}`,
          },
        },
      }
    }
    return {
      record: {
        ...base,
        state: 'failed',
        failure: { code: result.code, message: result.message },
      },
    }
  } catch (error) {
    if (error instanceof ReplayError) {
      return { refusal: { code: error.code, message: error.message } }
    }
    return {
      record: {
        ...address,
        rngSeed,
        runId,
        conversationId,
        startedAt,
        endedAt: input.now(),
        state: 'failed',
        failure: { code: 'launch-failed', message: messageOf(error) },
      },
    }
  }
}

interface SpendReading {
  readonly spend?: ExecutionSpend
  readonly stop?: { state: ExecutionState; reason: { code: string; message: string } }
}

/**
 * What has been spent, read after a trial and never during one.
 *
 * The wait is the point. A projection's checkpoint can trail the log, and a
 * reading taken behind the work undercounts — which continues past the ceiling
 * rather than stopping early. So the runner reads the tail of the run it just
 * wrote and waits for the meter to have folded through it. A wait that rejects
 * means the meter stopped, and a ceiling that cannot be read cannot be enforced.
 */
async function readSpend(
  request: ExperimentRunRequest,
  experimentRef: string,
  trial: TrialRecord,
): Promise<SpendReading> {
  const waited = await catchUp(request, trial)
  if (waited !== undefined) return { stop: waited }
  const totals = await request.spend.totals.totals({
    reader: request.spend.metrics.reader,
    experimentRef,
  })
  const spend = spendOf(totals)
  return { spend, ...overCeiling(request.declaration.ceiling, spend) }
}

/**
 * Asks the host whether the next trial may run.
 *
 * The question carries the harness spend so far, so the host adds only what
 * its own records hold. A host with no hook is never asked, and the ceiling
 * counts harness spend alone.
 */
async function askHost(
  request: ExperimentRunRequest,
  experimentRef: string,
  trial: TrialAddress,
  spend: ExecutionSpend | undefined,
): Promise<{ state: ExecutionState; reason: { code: string; message: string } } | undefined> {
  const hook = request.spend.beforeTrial
  if (hook === undefined) return undefined
  let answer: HostSpendAnswer
  try {
    answer = await hook({
      declaration: request.declaration,
      experimentRef,
      trial,
      ...(spend === undefined ? {} : { spend }),
    })
  } catch (error) {
    return {
      state: 'ceiling-unenforceable',
      reason: {
        code: 'host-spend-unreadable',
        message:
          `the host could not say what it has spent outside the harness, so what has been` +
          ` spent is unknown: ${messageOf(error)}`,
      },
    }
  }
  if (answer.proceed) return undefined
  return {
    state: 'ceiling-reached',
    reason: { code: 'host-ceiling-reached', message: answer.spent },
  }
}

/**
 * Waits for the readers to reach the end of the run this trial just wrote.
 *
 * The tail is read rather than guessed at, so this is the exact position the
 * trial produced and not an interval anybody tuned. A reader that stopped
 * rejects here, and there is no reading to be had: the meter's answer is what
 * the ceiling is, so a meter that cannot answer stops the experiment.
 *
 * A trial whose run never opened has a tail of zero, and there is nothing to
 * wait for. Every other trial is waited on, including one that threw after its
 * run had already made model calls — that spend is real and this is the only
 * thing that puts its stream in front of the meter.
 *
 * The meter is also waited on for every sub-run under the trial's run, because
 * each has a stream of its own that nothing else asks the meter to read. A
 * sub-run the meter cannot read stops the experiment the same way.
 */
async function catchUp(
  request: ExperimentRunRequest,
  trial: TrialRecord,
): Promise<{ state: ExecutionState; reason: { code: string; message: string } } | undefined> {
  const { runId, conversationId } = trial
  const stream: StreamId = {
    scope: 'run',
    tenantId: request.declaration.tenantId,
    conversationId,
    runId,
  }

  let tail: number
  try {
    tail = await streamTail(request.driver, stream)
  } catch (error) {
    return meterUnreadable(error)
  }
  if (tail === 0) return undefined

  try {
    await request.spend.metrics.waitFor(stream, tail)
    await meterSubRuns(request, trial)
  } catch (error) {
    return meterUnreadable(error)
  }

  if (request.scoring !== undefined) {
    try {
      await request.scoring.waitFor(stream, tail)
    } catch (error) {
      return {
        state: 'stopped',
        reason: {
          code: 'scoring-stopped',
          message:
            `the scoring projection stopped before folding run ${runId}, so the rest of this` +
            ` experiment would spend money for scores nobody writes: ${messageOf(error)}`,
        },
      }
    }
  }
  return undefined
}

/** How many sub-runs the runner reads and waits on at once. */
const SUB_RUN_WAITS = 8

/**
 * Waits for the meter to reach the end of every sub-run under a trial's run.
 *
 * A sub-run has a stream of its own, and the meter reads only the streams it
 * is asked to read. Without this wait, the rows of a sub-run could be missing
 * from the total the ceiling is checked against.
 *
 * The sub-runs are listed once, after the trial has ended. A sub-run that host
 * code starts or keeps writing after that is outside this wait.
 */
async function meterSubRuns(request: ExperimentRunRequest, trial: TrialRecord): Promise<void> {
  const scope = { tenantId: request.declaration.tenantId, conversationId: trial.conversationId }
  const subRuns = await subRunsOf(request.driver, scope, trial.runId)
  for (let at = 0; at < subRuns.length; at += SUB_RUN_WAITS) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- a few at a time, so a trial with many sub-runs cannot flood the driver
    await Promise.all(
      subRuns.slice(at, at + SUB_RUN_WAITS).map(async (subRun) => {
        const tail = await streamTail(request.driver, subRun)
        // Opened and never written: it holds no spend and nothing to wait for.
        if (tail > 0) await request.spend.metrics.waitFor(subRun, tail)
      }),
    )
  }
}

function meterUnreadable(error: unknown): {
  state: ExecutionState
  reason: { code: string; message: string }
} {
  return {
    state: 'ceiling-unenforceable',
    reason: {
      code: 'meter-unreadable',
      message:
        `the metrics projection could not be read up to the end of the run just written, so` +
        ` what has been spent is unknown: ${messageOf(error)}`,
    },
  }
}

function spendOf(totals: SpendTotals): ExecutionSpend {
  const totalTokens =
    totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  return {
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    totalTokens,
    ...(totals.cost === undefined
      ? {}
      : { cost: { currency: totals.cost.currency, amount: totals.cost.amount } }),
    unpriced: totals.unpriced,
    ...(totals.unmetered === undefined || totals.unmetered === 0
      ? {}
      : { unmetered: totals.unmetered }),
  }
}

function overCeiling(
  ceiling: SpendCeiling,
  spend: ExecutionSpend,
): { stop?: { state: ExecutionState; reason: { code: string; message: string } } } {
  // Before either kind of ceiling, because an unmetered request is unknown in
  // tokens and in money alike.
  if ((spend.unmetered ?? 0) > 0) {
    return {
      stop: {
        state: 'ceiling-unenforceable',
        reason: {
          code: 'unmetered-spend',
          message:
            `${spend.unmetered} request(s) went out from a process that died before any response` +
            ` was recorded, so what has been spent is not known and no ceiling can be enforced`,
        },
      },
    }
  }
  if (ceiling.kind === 'tokens') {
    if (spend.totalTokens < ceiling.totalTokens) return {}
    return {
      stop: {
        state: 'ceiling-reached',
        reason: {
          code: 'ceiling-reached',
          message: `${spend.totalTokens} token(s) spent against a ceiling of ${ceiling.totalTokens}`,
        },
      },
    }
  }
  if (spend.unpriced > 0) {
    return {
      stop: {
        state: 'ceiling-unenforceable',
        reason: {
          code: 'unpriced-spend',
          message:
            `${spend.unpriced} metered row(s) carried spend nobody could price, so the money` +
            ` spent so far is not known and a money ceiling cannot be enforced`,
        },
      },
    }
  }
  const { cost } = spend
  if (cost === undefined) return {}
  if (cost.currency !== ceiling.currency) {
    return {
      stop: {
        state: 'ceiling-unenforceable',
        reason: {
          code: 'currency-mismatch',
          message:
            `the meter priced this in ${cost.currency} and the ceiling is in ${ceiling.currency},` +
            ` and nothing here converts between them`,
        },
      },
    }
  }
  if (cost.amount < ceiling.amount) return {}
  return {
    stop: {
      state: 'ceiling-reached',
      reason: {
        code: 'ceiling-reached',
        message: `${cost.amount} ${cost.currency} spent against a ceiling of ${ceiling.amount}`,
      },
    },
  }
}

/** One conversation per trial, named by the coordinates that make it unique. */
function defaultConversationFor(trial: TrialAddress): string {
  return `eval_${trial.experimentRef}_${trial.variantId}_${trial.trialIndex}_${trial.caseRef}`
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
