/**
 * The runner end to end, over a real driver, a real hub, a real meter and a
 * real scoring projection.
 *
 * Nothing here fakes the numbers the runner reads. The ceiling test stops
 * because the metrics projection folded the eval runs and totalled the tokens
 * they really used, which is the only version of that test that would notice
 * the experiment's own id failing to reach a metered row.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { StreamHub, type OpenedStream, type OpenOptions, type StreamId } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { createMetricsProjection, MemoryMetricsStore } from '../metrics/index.js'
import {
  CONTEXT_ASSEMBLED,
  inlineText,
  readStream,
  RUN_STARTED,
  type ContextAssembledPayload,
  type ModelAdapter,
  type ModelResponse,
} from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { runId as toRunId, toolCallId as toToolCallId } from '../events/index.js'
import { decodeEvent, encodeEvent } from '../events/codec.js'
import { newEventId } from '../events/ulid.js'
import { captureCase } from './capture.js'
import type { CaseId } from './case.js'
import { MemoryDatasetStore } from './dataset-store.js'
import { distributionsOf, type VariantDistribution } from './distribution.js'
import { MemoryExecutionStore, type ExperimentExecution, type TrialRecord } from './execution.js'
import type { ExperimentDeclaration, SpendCeiling } from './experiment.js'
import { MemoryExperimentStore } from './experiment-store.js'
import { createScoringProjection } from './projection.js'
import {
  runExperiment,
  type HostSpendAnswer,
  type HostSpendQuestion,
  type SpendReader,
} from './runner.js'
import type { Scorer } from './scorer.js'
import { runCompleted, tokensUsed } from './scorers.js'
import { MemoryEvalStore } from './store.js'
import type { Variant, VariantCatalog, VariantConfig, VariantDelta } from './variant.js'
import {
  BASIS,
  CONTEXT,
  countingTools,
  DATASET_ID,
  jsonRenderer,
  newDataset,
  NOW,
  recordRun,
  recordSlotRun,
  MODEL_SETTINGS,
  SECRET_HASH_KEY,
  SOURCE_SCOPE,
  TENANT,
  TICKET_SLOT,
} from './replay.test-support.js'

const open: { close: () => Promise<void> | void }[] = []

afterEach(async () => {
  // Reverse order: a hub's reads must settle before the driver under it closes.
  for (const closeable of open.toReversed()) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- that ordering is the point
    await closeable.close()
  }
  open.length = 0
})

/** A model that answers the same way every time, so two trials differ in nothing the runner did. */
function steadyModel(outputTokens = 5): ModelAdapter {
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      return answer(outputTokens)
    },
  }
}

/**
 * A model whose reported usage walks a cycle, so the trials of one case come
 * out as different numbers. Three values against two cases, so each case sees
 * all three rather than the same one every time.
 */
function cyclingModel(outputs: readonly number[]): ModelAdapter {
  let index = 0
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      const output = outputs[index % outputs.length] ?? 5
      index += 1
      return answer(output)
    },
  }
}

/**
 * A model that asks for a tool every time. Under a one-step ceiling that means
 * every run pays for exactly one model call and then fails, which is the only
 * shape that reaches the ceiling and the fail-fast rule on the same trial.
 */
function askingModel(): ModelAdapter {
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      return {
        parts: [inlineText('looking', ['model-output'])],
        deltaCount: 1,
        toolCalls: [
          {
            toolCallId: toToolCallId('call_1'),
            name: 'search',
            arguments: inlineText('{"query":"x"}', ['tool-io'], 'application/json'),
          },
        ],
        stopReason: 'tool-use',
        usage: {
          normalized: { inputTokens: 10, outputTokens: 5 },
          provider: { input_tokens: 10, output_tokens: 5 },
        },
      }
    },
  }
}

/** A model that aborts the experiment from inside the call it was asked to make. */
function abortingModel(controller: AbortController): ModelAdapter {
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      controller.abort()
      throw new ModelStreamError('cancelled', 'the caller aborted', { parts: [], deltaCount: 0 })
    },
  }
}

/**
 * A driver that loses an eval conversation on the way out: every write lands and
 * closing the conversation throws.
 *
 * That is a trial whose run really made its model calls and really wrote them,
 * and which then threw before the runner saw a result. The recording the test
 * captures from is untouched, because only conversations the runner named fail.
 */
class LosesEvalConversations extends MemoryDriver {
  override async open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    const opened = await super.open(stream, options)
    if (stream.scope !== 'conversation' || !stream.conversationId.startsWith('eval_')) {
      return opened
    }
    return {
      tailSeq: opened.tailSeq,
      handle: {
        epoch: opened.handle.epoch,
        append: (records) => opened.handle.append(records),
        close: () => Promise.reject(new Error('the driver lost the conversation stream')),
      },
    }
  }
}

/** A stream holding one run's events. */
type RunStream = Extract<StreamId, { scope: 'run' }>

/**
 * A driver that puts a finished sub-run under every trial's run, as the
 * trial's stream closes.
 *
 * The sub-run repeats its parent's events under a run id of its own, with no
 * eval block, so it spends exactly what the trial spent. With `depth` above 1
 * each sub-run gets a sub-run of its own. With `unreadable`, the second record
 * of each sub-run is bytes no reader can decode.
 */
class AddsSubRuns extends MemoryDriver {
  readonly #depth: number
  readonly #unreadable: boolean

  constructor(options: { readonly depth?: number; readonly unreadable?: boolean } = {}) {
    super()
    this.#depth = options.depth ?? 1
    this.#unreadable = options.unreadable ?? false
  }

  override async open(stream: StreamId, options: OpenOptions = {}): Promise<OpenedStream> {
    const opened = await super.open(stream, options)
    if (stream.scope !== 'run' || !stream.conversationId.startsWith('eval_')) return opened
    return {
      tailSeq: opened.tailSeq,
      handle: {
        epoch: opened.handle.epoch,
        append: (records) => opened.handle.append(records),
        close: async () => {
          await opened.handle.close()
          let parent = stream
          for (let level = 0; level < this.#depth; level += 1) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- each sub-run copies the one above it
            parent = await this.#addSubRun(parent)
          }
        },
      },
    }
  }

  async #addSubRun(parent: RunStream): Promise<RunStream> {
    const child: RunStream = { ...parent, runId: toRunId(`${parent.runId}_sub`) }
    const records = (await this.read(parent, 1, 1000)).map((record) => {
      const decoded = decodeEvent(record.bytes)
      if (!decoded.ok || decoded.value.durability !== 'durable') {
        throw new Error('the test could not read the run it copies')
      }
      const event = decoded.value
      const copy = {
        ...event,
        id: newEventId(),
        runId: child.runId,
        parentRunId: parent.runId,
        payload: event.type === RUN_STARTED ? { runKind: 'conversation' } : event.payload,
      }
      return { seq: record.seq, bytes: encodeEvent(copy) }
    })
    const [first, second, ...rest] = records
    if (first === undefined || second === undefined) throw new Error('the copied run was empty')
    const { handle } = await super.open(child)
    await handle.append([
      first,
      this.#unreadable
        ? { seq: second.seq, bytes: new TextEncoder().encode('not an event') }
        : second,
      ...rest,
    ])
    await handle.close()
    return child
  }
}

function answer(outputTokens: number): ModelResponse {
  return {
    parts: [inlineText('done', ['model-output'])],
    deltaCount: 1,
    stopReason: 'end',
    usage: {
      normalized: { inputTokens: 10, outputTokens },
      provider: { input_tokens: 10, output_tokens: outputTokens },
    },
  }
}

/** Succeeds once and fails ever after, which is bad luck rather than a broken variant. */
function failsAfterTheFirst(): ModelAdapter {
  let calls = 0
  return {
    providerId: 'fake',
    // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
    async send(): Promise<ModelResponse> {
      calls += 1
      if (calls === 1) return answer(5)
      throw new ModelStreamError('provider-down', 'the provider stopped answering', {
        parts: [],
        deltaCount: 0,
      })
    },
  }
}

/** Throws the first time it is asked and answers 1 after that. */
function throwsOnce(): Scorer {
  let scored = 0
  return {
    id: 'test/throws-once',
    version: 1,
    score: () => {
      scored += 1
      if (scored === 1) throw new Error('the scorer could not read this run')
      return { value: 1, passed: true }
    },
  }
}

/** Zero for every run, however it went. The other half of "abandoned is not the same as lost". */
const alwaysZero: Scorer = {
  id: 'test/always-zero',
  version: 1,
  score: () => ({ value: 0, passed: false }),
}

interface Harness {
  readonly driver: MemoryDriver
  readonly datasets: MemoryDatasetStore
  readonly executions: MemoryExecutionStore
  readonly scores: MemoryEvalStore
  readonly metrics: MemoryMetricsStore
  readonly cases: readonly CaseId[]
  readonly datasetVersion: number
  run(options: RunOptions): Promise<ExperimentExecution>
}

interface RunOptions {
  readonly adapter: ModelAdapter
  readonly ceiling: SpendCeiling
  /** Under every variant, the baseline included. */
  readonly baseline?: VariantDelta
  readonly variants?: readonly Variant[]
  /** The code the variants may name by id. */
  readonly catalog?: VariantCatalog
  readonly trials?: number
  readonly failFastAfter?: number
  readonly scorers?: readonly Scorer[]
  readonly signal?: AbortSignal
  /** Defaults to the version the dataset is at. */
  readonly datasetVersion?: number
  readonly onTrial?: (trial: TrialRecord) => void
  /** Stands between the runner and the metrics store, for a test that needs a reading the store cannot make. */
  readonly totals?: (metrics: MemoryMetricsStore) => SpendReader
  /** Reads the ceiling through a promise, the way a store over a network database answers. */
  readonly asyncTotals?: boolean
  /** The host's own spend check, asked before every trial. */
  readonly beforeTrial?: (question: HostSpendQuestion) => HostSpendAnswer | Promise<HostSpendAnswer>
}

interface HarnessOptions {
  /** Defaults to a plain one. Given so a test can run against a driver that misbehaves. */
  readonly driver?: MemoryDriver
  /** Adds one more case whose recorded prompt held a slot member. */
  readonly withSlotCase?: boolean
}

/** A dataset of `count` captured cases, with every store and projection a run needs. */
async function harness(count: number, harnessOptions: HarnessOptions = {}): Promise<Harness> {
  const driver = harnessOptions.driver ?? new MemoryDriver()
  open.push(driver)
  const datasets = new MemoryDatasetStore()
  await newDataset(datasets)

  const { registry } = countingTools()
  const slotRun =
    harnessOptions.withSlotCase === true
      ? await recordSlotRun(driver, [{ text: 'the ticket is about a flaky test' }])
      : undefined
  const cases: CaseId[] = []
  for (let index = 0; index < count; index += 1) {
    // One at a time: each recording appends at the head the last one left.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const recorded = await recordRun(driver, [{ text: `answer ${index}` }], registry, {
      text: `question ${index}`,
    })
    // oxlint-disable-next-line eslint/no-await-in-loop
    const captured = await captureCase({
      driver,
      store: datasets,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: recorded.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!captured.ok) throw new Error(`the test could not capture a case: ${captured.code}`)
    cases.push(captured.case.caseId)
  }

  // Captured last so it is the dataset's last case, and recorded first because
  // the run that pins a slot has to start from an empty conversation.
  if (slotRun !== undefined) {
    const captured = await captureCase({
      driver,
      store: datasets,
      datasetId: DATASET_ID,
      source: { scope: SOURCE_SCOPE, runId: slotRun.runId },
      basis: BASIS,
      capturedBy: CONTEXT.principal,
      now: NOW,
    })
    if (!captured.ok) throw new Error(`the test could not capture its slot case: ${captured.code}`)
    cases.push(captured.case.caseId)
  }

  const dataset = await datasets.dataset(DATASET_ID)
  if (dataset === undefined) throw new Error('the test lost its dataset')

  const executions = new MemoryExecutionStore()
  const scores = new MemoryEvalStore()
  const metrics = new MemoryMetricsStore()

  return {
    driver,
    datasets,
    executions,
    scores,
    metrics,
    cases,
    datasetVersion: dataset.version,
    async run(options: RunOptions): Promise<ExperimentExecution> {
      const scorers = options.scorers ?? [runCompleted]
      const hub = new StreamHub(driver, { pollIntervalMs: 5, maxPollIntervalMs: 5 })
      open.push({ close: () => hub.close() })
      const meter = createMetricsProjection({
        driver,
        hub,
        store: metrics,
        reader: 'experiment-metrics',
      })
      open.push({ close: () => meter.stop() })
      const scoring = createScoringProjection({
        driver,
        hub,
        store: scores,
        reader: 'experiment-scores',
        scorers,
      })
      open.push({ close: () => scoring.stop() })

      const experiments = new MemoryExperimentStore()
      const declaration: ExperimentDeclaration = await experiments.declare({
        experimentId: 'exp_temperature',
        tenantId: TENANT,
        datasetId: DATASET_ID,
        datasetVersion: options.datasetVersion ?? dataset.version,
        ...(options.baseline === undefined ? {} : { baseline: options.baseline }),
        ...(options.variants === undefined ? {} : { variants: options.variants }),
        ...(options.trials === undefined ? {} : { trials: options.trials }),
        ceiling: options.ceiling,
        ...(options.failFastAfter === undefined ? {} : { failFastAfter: options.failFastAfter }),
        scorers: scorers.map((one) => one.id),
        declaredBy: CONTEXT.principal,
        declaredAt: NOW(),
      })

      const base: VariantConfig = {
        renderer: jsonRenderer,
        adapter: options.adapter,
        model: 'fake-1',
        modelSettings: MODEL_SETTINGS,
        assembly: { budgetLimit: 100_000 },
        slots: { declarations: [TICKET_SLOT] },
      }

      return await runExperiment({
        driver,
        datasets,
        executions,
        declaration,
        base,
        ...(options.catalog === undefined ? {} : { catalog: options.catalog }),
        scorers,
        secretHashKey: SECRET_HASH_KEY,
        context: CONTEXT,
        spend: {
          totals:
            options.totals?.(metrics) ??
            (options.asyncTotals === true
              ? { totals: (query) => Promise.resolve(metrics.totals(query)) }
              : metrics),
          metrics: meter,
          ...(options.beforeTrial === undefined ? {} : { beforeTrial: options.beforeTrial }),
        },
        scoring,
        now: NOW,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onTrial === undefined ? {} : { onTrial: options.onTrial }),
      })
    },
  }
}

/** The variant that moves the temperature, which is what a variant is for. */
const HOTTER: Variant = {
  variantId: 'hotter',
  label: 'temperature 0.9',
  delta: { modelSettings: { maxOutputTokens: 64, temperature: 0.9 } },
}

/** A step ceiling nothing can assemble under, so every one of its runs fails the same way. */
const BROKEN: Variant = {
  variantId: 'broken',
  delta: { assembly: { budgetLimit: 4 } },
}

/** What one trial's run recorded about how it was configured. */
async function recipeOf(
  driver: MemoryDriver,
  trial: TrialRecord,
): Promise<ContextAssembledPayload> {
  const stream: StreamId = {
    scope: 'run',
    tenantId: TENANT,
    conversationId: trial.conversationId,
    runId: trial.runId,
  }
  const assembled = (await readStream(driver, stream)).find(
    (event) => event.type === CONTEXT_ASSEMBLED,
  )
  if (assembled === undefined) throw new Error('that run assembled nothing')
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return assembled.payload as ContextAssembledPayload
}

function distributionFor(
  distributions: readonly VariantDistribution[],
  variantId: string,
): VariantDistribution {
  const found = distributions.find((one) => one.variantId === variantId)
  if (found === undefined) throw new Error(`no distribution for ${variantId}`)
  return found
}

describe('the runner', () => {
  it('runs the dataset once per variant per trial', async () => {
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [HOTTER],
      trials: 2,
    })

    // Three cases, two variants — the baseline is one of them — two trials.
    expect(execution.trialRecords).toHaveLength(12)
    expect(new Set(execution.trialRecords.map((trial) => trial.runId)).size).toBe(12)
    expect(execution.state).toBe('completed')
    expect(execution.variants.map((one) => [one.variantId, one.state])).toEqual([
      ['baseline', 'completed'],
      ['hotter', 'completed'],
    ])
    for (const outcome of execution.variants) {
      expect(outcome).toMatchObject({
        plannedExecutions: 6,
        attemptedExecutions: 6,
        completedExecutions: 6,
        casesTouched: 3,
      })
    }
    // The row went in as it started and again as it finished, and the stored
    // one is the finished one.
    const stored = await test.executions.execution(execution.experimentRef)
    expect(stored?.state).toBe('completed')
    expect(stored?.endedAt).toBe(NOW())
  })

  it('writes the case, the experiment, the variant and the trial onto every run', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [HOTTER],
      trials: 2,
    })

    const rows = test.scores.records()
    expect(rows).toHaveLength(8)
    for (const row of rows) {
      expect(row.runKind).toBe('eval')
      expect(row.experimentRef).toBe(execution.experimentRef)
      expect(row.sourceRunId).toBeDefined()
    }
    // Every corner of the cross product, once each.
    const seen = rows.map((row) => `${row.variantId}/${row.caseRef}/${row.trialIndex}`).toSorted()
    const wanted = ['baseline', 'hotter']
      .flatMap((variant) => test.cases.map((caseId) => ({ variant, caseId })))
      .flatMap(({ variant, caseId }) => [0, 1].map((trial) => `${variant}/${caseId}/${trial}`))
      .toSorted()
    expect(seen).toEqual(wanted)
  })

  it('gives every trial a seed of its own, and writes none of them onto the recipe', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      trials: 3,
    })

    expect(execution.trialRecords).toHaveLength(6)
    expect(new Set(execution.trialRecords.map((trial) => trial.rngSeed)).size).toBe(6)

    // Nothing in this build reads a seed, so the recipe must not carry one.
    // A recipe that did would tell every later reader these runs were seeded
    // and reproducible, which they are not.
    const [first] = execution.trialRecords
    if (first?.runId === undefined || first.conversationId === undefined) {
      throw new Error('the first trial wrote no run')
    }
    const stream: StreamId = {
      scope: 'run',
      tenantId: TENANT,
      conversationId: first.conversationId,
      runId: first.runId,
    }
    const assembled = (await readStream(test.driver, stream)).find(
      (event) => event.type === CONTEXT_ASSEMBLED,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recipe = assembled?.payload as ContextAssembledPayload | undefined
    expect(recipe?.rngSeed).toBeUndefined()
  })

  it('refuses a variant whose declarations cannot hold a case, before it runs anything', async () => {
    // Two cases carry no slot content and the third does, so this variant would
    // run two cases and be refused on the third — two cases paid for, a
    // comparison nobody can use, and the rest of the dataset dropped. The check
    // is the replay's own, made before the first run instead.
    const test = await harness(2, { withSlotCase: true })
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [
        { variantId: 'reshaped', delta: { slotDeclarations: [{ ...TICKET_SLOT, shape: 'set' }] } },
      ],
    })

    const reshaped = execution.variants.find((one) => one.variantId === 'reshaped')
    expect(reshaped).toMatchObject({
      state: 'refused',
      plannedExecutions: 3,
      attemptedExecutions: 0,
      casesTouched: 0,
    })
    expect(reshaped?.reason?.code).toBe('slot-shape-not-seedable')
    expect(reshaped?.reason?.message).toContain(test.cases[2] ?? '')
    // The baseline declares the slot the recording had, so it runs every case.
    expect(execution.variants[0]).toMatchObject({ state: 'completed', attemptedExecutions: 3 })
    expect(execution.trialRecords.every((trial) => trial.variantId === 'baseline')).toBe(true)
  })

  it('refuses a variant naming code the catalog does not hold', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [{ variantId: 'other-renderer', delta: { rendererId: 'nope' } }],
    })

    expect(execution.state).toBe('completed')
    expect(execution.variants[1]).toMatchObject({
      variantId: 'other-renderer',
      state: 'refused',
      attemptedExecutions: 0,
    })
    expect(execution.variants[1]?.reason?.code).toBe('unknown-renderer')
    expect(execution.variants[0]).toMatchObject({ state: 'completed', attemptedExecutions: 2 })
  })

  it('runs a variant under the per-step settings function it names', async () => {
    // Two turn shapes compared in one experiment: the baseline calls one model
    // on every step, and the variant's function sends step 0 to another.
    const models: string[] = []
    const adapter: ModelAdapter = {
      providerId: 'fake',
      // oxlint-disable-next-line typescript/require-await -- the interface returns a promise
      async send(request): Promise<ModelResponse> {
        models.push(request.model)
        return answer(5)
      },
    }
    const test = await harness(2)
    const execution = await test.run({
      adapter,
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [{ variantId: 'cheap-first', delta: { stepSettingsId: 'cheap-first' } }],
      catalog: {
        stepSettings: {
          'cheap-first': ({ stepIndex }) => (stepIndex === 0 ? { model: 'fake-small' } : {}),
        },
      },
    })

    expect(execution.variants.map((one) => one.state)).toStrictEqual(['completed', 'completed'])
    // The baseline runs first, one step per case, then the variant.
    expect(models).toStrictEqual(['fake-1', 'fake-1', 'fake-small', 'fake-small'])
  })

  it('refuses a variant naming a per-step settings function the catalog does not hold', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [{ variantId: 'reshaped', delta: { stepSettingsId: 'nope' } }],
    })

    expect(execution.variants[1]).toMatchObject({ variantId: 'reshaped', state: 'refused' })
    expect(execution.variants[1]?.reason?.code).toBe('unknown-step-settings')
  })

  it('writes what it got through when something on the way out throws', async () => {
    // A host's progress callback that breaks takes the experiment with it. The
    // money is already spent either way, so the row goes in before the error
    // leaves — a row still saying `running` would say an experiment that stopped
    // is still going, and the trials it managed would be lost.
    const test = await harness(3)
    await expect(
      test.run({
        adapter: steadyModel(),
        ceiling: { kind: 'tokens', totalTokens: 10_000 },
        onTrial: (trial) => {
          if (trial.caseRef === test.cases[1]) throw new Error('the progress printer broke')
        },
      }),
    ).rejects.toThrow('the progress printer broke')

    const [stored] = await test.executions.executions('exp_temperature')
    expect(stored?.state).toBe('stopped')
    expect(stored?.reason?.code).toBe('runner-failed')
    // Both trials that ran, the one whose callback threw included.
    expect(stored?.trialRecords).toHaveLength(2)
    expect(stored?.endedAt).toBe(NOW())
  })

  it('refuses a dataset version the dataset has not reached', async () => {
    const test = await harness(2)
    await expect(
      test.run({
        adapter: steadyModel(),
        ceiling: { kind: 'tokens', totalTokens: 10_000 },
        datasetVersion: test.datasetVersion + 1,
      }),
    ).rejects.toMatchObject({ code: 'unknown-dataset-version' })
  })

  it('runs one run per case for an experiment with no variants and no trial count', async () => {
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
    })

    expect(execution.trials).toBe(1)
    expect(execution.trialRecords).toHaveLength(3)
    expect(execution.variants).toHaveLength(1)
    expect(execution.variants[0]).toMatchObject({
      variantId: 'baseline',
      state: 'completed',
      plannedExecutions: 3,
    })
  })
})

describe('the spend ceiling', () => {
  it('stops the experiment, and leaves what already ran readable', async () => {
    const test = await harness(3)
    // Fifteen tokens a run, so the reading after the second is the first one
    // over. The run in flight is never cut short: the overshoot is one run.
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 20 },
      variants: [HOTTER],
      trials: 2,
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.reason?.code).toBe('ceiling-reached')
    expect(execution.trialRecords).toHaveLength(2)
    expect(execution.spend?.totalTokens).toBe(30)
    expect(execution.variants.map((one) => [one.variantId, one.state])).toEqual([
      ['baseline', 'ceiling-truncated'],
      ['hotter', 'not-run'],
    ])
    // Trial-major, so what ran covers two different cases rather than two goes
    // at the first one.
    expect(new Set(execution.trialRecords.map((trial) => trial.caseRef)).size).toBe(2)

    // And the runs that did happen are scored and readable.
    const distributions = distributionsOf(execution, test.scores.records())
    expect(distributionFor(distributions, 'baseline')).toMatchObject({
      state: 'ceiling-truncated',
      trials: 2,
      scored: 2,
      passed: 2,
    })
  })

  it('reads the same ceiling from a store that answers with a promise', async () => {
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 20 },
      variants: [HOTTER],
      trials: 2,
      asyncTotals: true,
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.spend?.totalTokens).toBe(30)
  })

  it('leaves a variant whose last trial hit the ceiling readable as a full result', async () => {
    const test = await harness(2)
    // Two runs at fifteen tokens each, and a ceiling of exactly thirty. The
    // reading after the last planned trial is the one that stops the
    // experiment — and that variant still ran everything it planned to.
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 30 },
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.trialRecords).toHaveLength(2)
    // Coverage is coverage. Marking this truncated would drop a fully covered
    // variant out of every comparison for a reason that is not about it.
    expect(execution.variants[0]).toMatchObject({
      variantId: 'baseline',
      state: 'completed',
      plannedExecutions: 2,
      attemptedExecutions: 2,
      completedExecutions: 2,
    })
    expect(distributionsOf(execution, test.scores.records())[0]?.state).toBe('completed')
  })

  it('counts a trial that threw after its run had already made model calls', async () => {
    // The run lands in full and the trial throws on the way out. Its tokens are
    // as real as any other trial's, and the meter only reads streams it is
    // pointed at — so a runner that lost the run id here would spend the whole
    // dataset with the ceiling reading zero.
    const test = await harness(3, { driver: new LosesEvalConversations() })
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 20 },
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.spend?.totalTokens).toBe(30)
    expect(execution.trialRecords).toHaveLength(2)
    for (const trial of execution.trialRecords) {
      expect(trial.state).toBe('failed')
      expect(trial.failure?.code).toBe('launch-failed')
      // Named before the run started, which is the only reason its spend is
      // reachable at all.
      expect(trial.runId).toBeDefined()
    }
  })

  it('counts the sub-run a trial started', async () => {
    // Each trial spends fifteen tokens and its sub-run fifteen more. Nothing
    // here asks the meter to follow the conversation, so the runner's own wait
    // is the only thing that puts the sub-run's stream in front of the meter.
    // A reading of the trials alone would be 15, 30 and 45 and run all three.
    const test = await harness(3, { driver: new AddsSubRuns() })
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 40 },
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.trialRecords).toHaveLength(2)
    expect(execution.spend?.totalTokens).toBe(60)
  })

  it('counts a sub-run of a sub-run', async () => {
    const test = await harness(3, { driver: new AddsSubRuns({ depth: 2 }) })
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 40 },
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.trialRecords).toHaveLength(1)
    expect(execution.spend?.totalTokens).toBe(45)
  })

  it('stops when the meter cannot read a sub-run', async () => {
    // The sub-run may hold spend, and the meter cannot say how much.
    const test = await harness(3, { driver: new AddsSubRuns({ unreadable: true }) })
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 1000 },
    })

    expect(execution.state).toBe('ceiling-unenforceable')
    expect(execution.reason?.code).toBe('meter-unreadable')
    expect(execution.trialRecords).toHaveLength(1)
  })

  it('stops rather than guess when a money ceiling has nothing to price against', async () => {
    const test = await harness(3)
    // No price sheet on the meter, so every metered row is spend nobody could
    // price. A money ceiling read off that would sit at zero forever.
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'money', currency: 'USD', amount: 100 },
      trials: 2,
    })

    expect(execution.state).toBe('ceiling-unenforceable')
    expect(execution.reason?.code).toBe('unpriced-spend')
    expect(execution.trialRecords).toHaveLength(1)
    expect(execution.spend?.unpriced).toBeGreaterThan(0)
  })

  it('stops when a request went out that nobody could meter', async () => {
    const test = await harness(3)
    // The reading carries one request recovery closed after its process died.
    // It may have cost anything, so a token ceiling far above the rest of the
    // spend still cannot say the experiment is under it.
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      trials: 2,
      totals: (metrics) => ({
        totals: (query) => ({ ...metrics.totals(query), unmetered: 1 }),
      }),
    })

    expect(execution.state).toBe('ceiling-unenforceable')
    expect(execution.reason?.code).toBe('unmetered-spend')
    expect(execution.trialRecords).toHaveLength(1)
    expect(execution.spend?.unmetered).toBe(1)
  })
})

describe('the host spend check', () => {
  it('asks before every trial and hands over the harness spend so far', async () => {
    const test = await harness(2)
    const asked: HostSpendQuestion[] = []
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      beforeTrial: (question) => {
        asked.push(question)
        return { proceed: true }
      },
    })

    expect(execution.state).toBe('completed')
    expect(asked).toHaveLength(2)
    // Nothing has been read before the first trial, so there is no spend to hand over.
    expect(asked[0]?.spend).toBeUndefined()
    expect(asked[0]?.trial).toMatchObject({ variantId: 'baseline', trialIndex: 0 })
    expect(asked[0]?.experimentRef).toBe(execution.experimentRef)
    expect(asked[0]?.declaration.experimentId).toBe('exp_temperature')
    expect(asked[1]?.spend?.totalTokens).toBe(15)
  })

  it('stops the experiment when the host says its own spend is over', async () => {
    const test = await harness(3)
    // A weather tool that pays for each lookup, say, which the meter never sees.
    // The host counts two trials' worth of lookups and refuses the third.
    let lookups = 0
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'money', currency: 'USD', amount: 1 },
      trials: 2,
      // Priced at nothing, so the harness never stops this on its own.
      totals: (metrics) => ({
        totals: (query) => ({
          ...metrics.totals(query),
          unpriced: 0,
          cost: { currency: 'USD', amount: 0 },
        }),
      }),
      beforeTrial: () => {
        if (lookups >= 2)
          return { proceed: false, spent: '1.00 USD in lookups against a ceiling of 1' }
        lookups += 1
        return { proceed: true }
      },
      variants: [HOTTER],
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.reason).toEqual({
      code: 'host-ceiling-reached',
      message: '1.00 USD in lookups against a ceiling of 1',
    })
    expect(execution.trialRecords).toHaveLength(2)
    expect(execution.variants.map((one) => [one.variantId, one.state])).toEqual([
      ['baseline', 'ceiling-truncated'],
      ['hotter', 'not-run'],
    ])
  })

  it('leaves a variant the host stopped before its first trial as not run', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [HOTTER],
      beforeTrial: (question) =>
        question.trial.variantId === 'hotter'
          ? { proceed: false, spent: 'the notes service budget is spent' }
          : { proceed: true },
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.variants.map((one) => [one.variantId, one.state])).toEqual([
      ['baseline', 'completed'],
      ['hotter', 'not-run'],
    ])
  })

  it('stops as unenforceable when the host cannot answer', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      beforeTrial: () => Promise.reject(new Error('spend table unreachable')),
    })

    expect(execution.state).toBe('ceiling-unenforceable')
    expect(execution.reason?.code).toBe('host-spend-unreadable')
    expect(execution.reason?.message).toContain('spend table unreachable')
    expect(execution.trialRecords).toHaveLength(0)
  })
})

describe('fail-fast', () => {
  it('abandons a variant whose first runs all fail, and does not run the rest', async () => {
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [BROKEN],
      failFastAfter: 2,
    })

    expect(execution.state).toBe('completed')
    const [baseline, broken] = execution.variants
    expect(baseline).toMatchObject({
      variantId: 'baseline',
      state: 'completed',
      attemptedExecutions: 3,
      completedExecutions: 3,
    })
    expect(broken).toMatchObject({
      variantId: 'broken',
      state: 'abandoned',
      plannedExecutions: 3,
      attemptedExecutions: 2,
      completedExecutions: 0,
    })
    expect(broken?.reason?.code).toBe('fail-fast')
    // The claim in one line: the third case was never run under it.
    expect(broken?.attemptedExecutions).toBeLessThan(broken?.plannedExecutions ?? 0)
    expect(execution.trialRecords.filter((trial) => trial.variantId === 'broken')).toHaveLength(2)
    // And the two that did run failed for the reason the variant was broken by.
    for (const trial of execution.trialRecords.filter((one) => one.variantId === 'broken')) {
      expect(trial.state).toBe('failed')
      expect(trial.failure?.code).toBe('over-hard-limit')
    }
  })

  it('does not give up on a variant that already ran everything it planned to', async () => {
    // Three executions, a threshold of three, and every one of them fails. There
    // was no rest to skip: this variant covered the dataset and lost, which is a
    // result and belongs beside the other variants rather than out of the
    // comparison.
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [BROKEN],
      failFastAfter: 3,
    })

    const broken = execution.variants.find((one) => one.variantId === 'broken')
    expect(broken).toMatchObject({
      state: 'completed',
      plannedExecutions: 3,
      attemptedExecutions: 3,
      completedExecutions: 0,
      casesTouched: 3,
    })
    expect(broken?.reason).toBeUndefined()
  })

  it('keeps the reason a variant was given up on when the same trial hit the ceiling', async () => {
    // Fifteen tokens a run and a ceiling of thirty, so the second trial is both
    // the second failure in a row and the one that spends the last of the money.
    // Why the experiment stopped and what this variant was are two facts, and
    // nothing but this row records the second one.
    const test = await harness(3)
    const execution = await test.run({
      adapter: askingModel(),
      baseline: { assembly: { maxSteps: 1 } },
      ceiling: { kind: 'tokens', totalTokens: 30 },
      failFastAfter: 2,
    })

    expect(execution.state).toBe('ceiling-reached')
    expect(execution.reason?.code).toBe('ceiling-reached')
    expect(execution.trialRecords).toHaveLength(2)
    expect(execution.variants[0]).toMatchObject({
      variantId: 'baseline',
      state: 'abandoned',
      attemptedExecutions: 2,
      completedExecutions: 0,
    })
    expect(execution.variants[0]?.reason?.code).toBe('fail-fast')
    // And the reason names what the failures were, so a broken configuration
    // reads apart from a driver that was down.
    expect(execution.variants[0]?.reason?.message).toContain('max-steps')
  })

  it('does not count a trial the caller cut short against the variant', async () => {
    const controller = new AbortController()
    const test = await harness(3)
    const execution = await test.run({
      adapter: abortingModel(controller),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      failFastAfter: 1,
      signal: controller.signal,
    })

    // One failed trial and a threshold of one. The failure was the caller
    // pressing stop, so it says nothing about how the variant was configured.
    expect(execution.trialRecords).toHaveLength(1)
    expect(execution.trialRecords[0]?.state).toBe('failed')
    expect(execution.state).toBe('stopped')
    expect(execution.reason?.code).toBe('aborted')
    expect(execution.variants[0]?.state).toBe('ceiling-truncated')
    expect(execution.variants[0]?.reason?.code).not.toBe('fail-fast')
  })

  it('does not give up on a variant whose failures came after a run that worked', async () => {
    // The first trial completes and the two after it fail. That is the bad luck
    // an experiment is built to measure, not a configuration that cannot run —
    // and fail-fast is off for good the moment anything completes.
    const test = await harness(3)
    const execution = await test.run({
      adapter: failsAfterTheFirst(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      failFastAfter: 2,
    })

    expect(execution.state).toBe('completed')
    expect(execution.variants[0]).toMatchObject({
      variantId: 'baseline',
      state: 'completed',
      attemptedExecutions: 3,
      completedExecutions: 1,
    })
    expect(execution.trialRecords.map((trial) => trial.state)).toEqual([
      'completed',
      'failed',
      'failed',
    ])
  })

  it('tells an abandoned variant from one that ran everything and scored zero', async () => {
    const test = await harness(3)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [BROKEN],
      failFastAfter: 2,
      scorers: [alwaysZero],
    })

    const distributions = distributionsOf(execution, test.scores.records())
    const baseline = distributionFor(distributions, 'baseline')
    const broken = distributionFor(distributions, 'broken')

    // The numbers are the same. Every one of them.
    expect(baseline.mean).toBe(0)
    expect(broken.mean).toBe(0)
    expect(baseline.passed).toBe(0)
    expect(broken.passed).toBe(0)

    // The state is what tells them apart, and it comes off the execution rather
    // than off the rows, because a run that never started wrote no row.
    expect(baseline.state).toBe('completed')
    expect(broken.state).toBe('abandoned')
    expect(baseline.trials).toBe(3)
    expect(broken.trials).toBe(2)
  })
})

describe('the results query', () => {
  it('reports counts and spread over the trials of a case', async () => {
    const test = await harness(2)
    const execution = await test.run({
      adapter: cyclingModel([5, 25, 45]),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      trials: 3,
      scorers: [tokensUsed],
    })

    const [distribution] = distributionsOf(execution, test.scores.records())
    expect(distribution).toMatchObject({
      variantId: 'baseline',
      state: 'completed',
      scorerId: 'whorl/tokens-used',
      scorerVersion: 1,
      cases: 2,
      trials: 6,
      scored: 6,
      errored: 0,
      // This scorer makes no pass/fail claim, so nothing is judged and no pass
      // rate is invented from the mean.
      judged: 0,
      passed: 0,
      min: 15,
      max: 55,
      mean: 35,
    })
    expect(distribution?.stdDev).toBeGreaterThan(0)

    // Three trials of one case, and they did not all come out the same.
    expect(distribution?.perCase).toHaveLength(2)
    for (const perCase of distribution?.perCase ?? []) {
      expect(perCase).toMatchObject({ trials: 3, scored: 3, min: 15, max: 55, mean: 35 })
      expect(perCase.variance).toBeCloseTo(800 / 3, 6)
    }
  })

  it('counts a scorer that threw and leaves it out of the mean', async () => {
    // One row where the scorer broke and three where it said 1. A broken scorer
    // averaged in as a zero would report 0.75 and read as three quarters of the
    // runs passing.
    const test = await harness(2)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      trials: 2,
      scorers: [throwsOnce()],
    })

    const [distribution] = distributionsOf(execution, test.scores.records())
    expect(distribution).toMatchObject({ trials: 4, scored: 3, errored: 1, judged: 3, passed: 3 })
    expect(distribution?.mean).toBe(1)
  })

  it('records what a variant changed on the runs it produced', async () => {
    // The whole design rests on this: a variant is a delta in the terms the
    // recipe already records, so the run says what it ran under without anybody
    // writing it down twice.
    const test = await harness(1)
    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [HOTTER],
    })

    const byVariant = new Map(
      execution.trialRecords.map((trial) => [trial.variantId, trial] as const),
    )
    const baseline = byVariant.get('baseline')
    const hotter = byVariant.get('hotter')
    if (baseline === undefined || hotter === undefined) throw new Error('a variant did not run')

    expect((await recipeOf(test.driver, baseline)).modelSettings.temperature).toBeUndefined()
    expect((await recipeOf(test.driver, hotter)).modelSettings).toEqual({
      maxOutputTokens: 64,
      temperature: 0.9,
    })
  })

  it('leaves a case no variant could run out of the walk, and says which', async () => {
    const test = await harness(3)
    const [first] = test.cases
    if (first === undefined) throw new Error('the test lost its cases')
    await test.datasets.tombstoneCase(first, { tombstonedAt: NOW(), reason: 'host' })

    const execution = await test.run({
      adapter: steadyModel(),
      ceiling: { kind: 'tokens', totalTokens: 10_000 },
      variants: [HOTTER],
    })

    // Dropped once, before the walk, so both variants ran the same two cases.
    // Refusing a variant on it would have given each variant a different case
    // set with nothing saying so.
    expect(execution.cases).toHaveLength(2)
    expect(execution.skippedCases).toEqual([
      { caseRef: first, code: 'case-tombstoned', message: expect.any(String) },
    ])
    expect(execution.variants.every((one) => one.state === 'completed')).toBe(true)
    expect(execution.trialRecords).toHaveLength(4)
  })
})
