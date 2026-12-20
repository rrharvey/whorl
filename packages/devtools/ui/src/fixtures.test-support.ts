/**
 * Conversations to render in tests.
 *
 * The ids in the devtools types are branded strings, and the functions that
 * mint them live in a package this one only ever imports types from — nothing
 * from the server enters the browser bundle. So a fixture states that a plain
 * string is one of those ids rather than making one. That is a test-only
 * shortcut and the single reason for the assertion below.
 */

import type { Place } from './router.js'
import type { HostRecord, TimelineRun } from '../../dist/index.js'
import type {
  ConversationReport,
  ConversationTimeline,
  ConversationTreeView,
  CostRollup,
  RunReport,
  TimelineEvent,
} from '../../dist/advanced.js'

// The type parameter appears only in the return on purpose: which brand is
// meant comes from where the value is being put, never from the string itself.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-parameters -- see the note above
const id = <T extends string>(value: string): T => value as T

export function node(
  nodeId: string,
  role: string,
  parentNodeId?: string,
): ConversationTreeView['nodes'][number] {
  return {
    nodeId: id(nodeId),
    role: id(role),
    parts: [
      {
        kind: 'inline',
        mediaType: 'text/plain',
        bytes: 12,
        hash: 'sha256:00',
        tags: ['user-content'],
        text: `said by ${role}`,
      },
    ],
    interrupted: false,
    onPath: true,
    ts: 100,
    ...(parentNodeId === undefined ? {} : { parentNodeId: id<string>(parentNodeId) }),
  }
}

export const TREE: ConversationTreeView = {
  head: 'n2',
  deleted: false,
  archived: false,
  branches: [],
  nodes: [node('n1', 'user'), node('n2', 'assistant', 'n1')],
}

export function event(
  seq: number,
  ts: number,
  type: string,
  extra: Partial<
    Omit<TimelineEvent, 'seq' | 'ts' | 'type' | 'payload' | 'runId' | 'causedByRunId'>
  > & {
    readonly runId?: string
    /** The run whose work produced a conversation event, such as a reply it appended. */
    readonly causedByRunId?: string
  } = {},
): TimelineEvent {
  const { runId, causedByRunId, ...rest } = extra
  return {
    id: `ev-${runId ?? 'conversation'}-${seq}`,
    seq,
    ts,
    type,
    payload: {},
    envelope: {
      ev: 1,
      v: 1,
      traceId: 'trace-1',
      tenantId: 'tenant-1',
      initiator: 'system',
      principal: 'person-1',
    },
    ...rest,
    ...(runId === undefined ? {} : { runId: id<TimelineEvent['runId'] & string>(runId) }),
    ...(causedByRunId === undefined
      ? {}
      : { causedByRunId: id<TimelineEvent['runId'] & string>(causedByRunId) }),
  }
}

type Metrics = TimelineRun['metrics']

/** What a run or conversation spent: nothing, unless `spent` says otherwise. */
export function metrics(spent: Partial<Metrics> = {}): Metrics {
  return {
    modelCalls: 0,
    toolCalls: 0,
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    unpriced: 0,
    unmetered: 0,
    ...spent,
  }
}

export function run(
  runId: string,
  sequence: number,
  outcome = 'succeeded',
  spent: Partial<Metrics> = {},
): TimelineRun {
  return {
    runId: id(runId),
    sequence,
    outcome: id(outcome),
    headNodeId: 'n1',
    stepCount: 1,
    modelCalls: 1,
    toolCalls: 1,
    metrics: metrics(spent),
  }
}

export function timelineOf(
  events: readonly TimelineEvent[],
  runs: readonly TimelineRun[] = [run('r1', 1)],
  spent: Partial<Metrics> = {},
  calls: ConversationTimeline['calls'] = [],
  /** The reports and the state of the host's records, when a test needs them. */
  extra: Pick<ConversationTimeline, 'reports' | 'hostRecords' | 'priceSheet' | 'report'> = {},
): ConversationTimeline {
  return { events, runs, metrics: metrics(spent), calls, ...extra }
}

type Tokens = RunReport['tokens']['modelCalls']

/** Four token counts, zero unless given. */
export function tokens(counts: Partial<Tokens> = {}): Tokens {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...counts }
}

/**
 * A cost rollup. With `amount` it is a complete total in US dollars under
 * sheet `test@1`, all of it from model calls unless `parts` says otherwise.
 */
export function rollup(
  spent: { readonly amount?: number } & Partial<Omit<CostRollup, 'total'>> = {},
): CostRollup {
  const { amount, ...rest } = spent
  return {
    ...(amount === undefined
      ? {}
      : { total: { currency: 'USD', amount, priceSheetVersions: ['test@1'] } }),
    parts: { modelCalls: amount ?? 0, hostRecords: 0, hostStated: 0, subRuns: 0 },
    apart: [],
    unpricedModelCalls: 0,
    unmeteredModelCalls: 0,
    hostRecords: { priced: 0, stated: 0, unpriced: 0, uncosted: 0 },
    complete: true,
    ...rest,
  }
}

type Node = RunReport['steps'][number]['children'][number]

/** A completed model call of `model`, priced at `amount` when given. */
export function modelNode(
  startTs: number,
  endTs: number,
  extra: { readonly amount?: number; readonly model?: string } & Partial<
    Omit<Extract<Node, { kind: 'model-call' }>, 'kind'>
  > = {},
): Node {
  const { amount, model = 'nimbus-large', ...rest } = extra
  return {
    kind: 'model-call',
    span: { startTs, endTs, tookMs: endTs - startTs },
    model,
    outcome: 'completed',
    stopReason: 'end',
    usage: { inputTokens: 100, outputTokens: 10 },
    cost:
      amount === undefined
        ? { state: 'unpriced', reason: 'no-price-sheet' }
        : {
            state: 'priced',
            currency: 'USD',
            amount,
            priceSheetVersion: 'test@1',
            breakdown: { input: amount, output: 0 },
          },
    ...rest,
  }
}

/** A tool call that completed, with what sits under it. */
export function toolNode(
  toolCallId: string,
  name: string,
  startTs: number,
  endTs: number,
  extra: Partial<Omit<Extract<Node, { kind: 'tool-call' }>, 'kind' | 'toolCallId' | 'name'>> = {},
): Node {
  return {
    kind: 'tool-call',
    toolCallId,
    name,
    span: { startTs, endTs, tookMs: endTs - startTs },
    outcome: 'completed',
    fulfilledBy: 'tool',
    outsideMs: 0,
    ownMs: endTs - startTs,
    cost: rollup(),
    children: [],
    ...extra,
  }
}

/** A host record of an outside call, with the cost the server gave it. */
export function recordNode(
  record: Partial<Omit<HostRecord, 'runId'>> & { readonly id: string; readonly runId: string },
  cost: Extract<Node, { kind: 'host-record' }>['cost'] = { basis: 'none' },
): Node {
  const { runId, ...rest } = record
  const full: HostRecord = {
    ts: 0,
    endedTs: 1,
    kind: 'search',
    label: record.id,
    outcome: 'completed',
    ...rest,
    runId: id(runId),
  }
  return {
    kind: 'host-record',
    record: full,
    span: {
      startTs: full.ts,
      ...(full.endedTs === undefined
        ? {}
        : { endTs: full.endedTs, tookMs: full.endedTs - full.ts }),
    },
    cost,
  }
}

/**
 * A run's report. Each entry of `steps` is one step's nodes. The time split
 * puts the whole run in "everything else" unless `time` says otherwise.
 */
export function report(
  runId: string,
  startTs: number,
  endTs: number | undefined,
  steps: readonly (readonly Node[])[],
  extra: Partial<Omit<RunReport, 'runId' | 'steps'>> = {},
): RunReport {
  const elapsedMs = (endTs ?? startTs) - startTs
  return {
    runId: id(runId),
    outcome: id(endTs === undefined ? 'running' : 'succeeded'),
    span: { startTs, ...(endTs === undefined ? {} : { endTs, tookMs: elapsedMs }) },
    cost: rollup(),
    tokens: { modelCalls: tokens(), hostRecords: tokens() },
    time: {
      elapsedMs,
      activeMs: elapsedMs,
      open: endTs === undefined,
      buckets: {
        beforeRequest: { ms: 0 },
        modelCalls: { ms: 0, retryWaitMs: 0 },
        guardrail: { ms: 0 },
        tools: { ms: 0 },
        clientWait: { ms: 0 },
        subRuns: { ms: 0 },
        other: { ms: elapsedMs },
      },
    },
    signals: {
      steps: steps.length,
      requestBytesByStep: [],
      stopReasons: {},
      missedToolCalls: 0,
      retries: 0,
      retryWaitMs: 0,
      tools: { errors: 0, failed: 0, denied: 0, expired: 0, notRun: 0 },
      guardrailVerdicts: {},
      guardrailRetries: { retried: 0, fallbacks: 0 },
      deviations: {},
      compactions: 0,
    },
    breakdown: { byModel: [], byTool: [], byHostRecordKind: [] },
    steps: steps.map((children, stepIndex) => ({
      stepIndex,
      span: { startTs, ...(endTs === undefined ? {} : { endTs }) },
      outcome: endTs === undefined ? 'open' : 'completed',
      children,
    })),
    loose: [],
    ...extra,
  }
}

/**
 * The conversation added up from its root reports, the way the server adds
 * it: each row is one report, the totals and parts are sums, and the whole is
 * complete only when every row is. Run numbers count from 1 unless
 * `sequences` says otherwise.
 */
export function conversationReport(
  roots: readonly RunReport[],
  extra: Partial<ConversationReport> & { readonly sequences?: readonly number[] } = {},
): ConversationReport {
  const { sequences, ...rest } = extra
  const sum = (pick: (cost: CostRollup) => number): number =>
    roots.reduce((total, root) => total + pick(root.cost), 0)
  const priced = roots.filter((root) => root.cost.total !== undefined)
  const counts = (key: keyof CostRollup['hostRecords']): number =>
    sum((cost) => cost.hostRecords[key])
  return {
    runs: roots.map((root, index) => ({
      runId: root.runId,
      sequence: sequences?.[index] ?? index + 1,
      outcome: root.outcome,
      span: root.span,
      cost: root.cost,
      elapsedMs: root.time.elapsedMs,
      activeMs: root.time.activeMs,
    })),
    wallMs: roots.reduce((total, root) => total + root.time.elapsedMs, 0),
    runMs: roots.reduce((total, root) => total + root.time.elapsedMs, 0),
    activeMs: roots.reduce((total, root) => total + root.time.activeMs, 0),
    cost: {
      ...(priced.length === 0
        ? {}
        : {
            total: {
              currency: 'USD',
              amount: sum((cost) => cost.total?.amount ?? 0),
              priceSheetVersions: ['test@1'],
            },
          }),
      parts: {
        modelCalls: sum((cost) => cost.parts.modelCalls),
        hostRecords: sum((cost) => cost.parts.hostRecords),
        hostStated: sum((cost) => cost.parts.hostStated),
        subRuns: sum((cost) => cost.parts.subRuns),
      },
      apart: roots.flatMap((root) => root.cost.apart),
      unpricedModelCalls: sum((cost) => cost.unpricedModelCalls),
      unmeteredModelCalls: sum((cost) => cost.unmeteredModelCalls),
      hostRecords: {
        priced: counts('priced'),
        stated: counts('stated'),
        unpriced: counts('unpriced'),
        uncosted: counts('uncosted'),
      },
      complete: roots.every((root) => root.cost.complete),
    },
    breakdown: {
      byModel: roots.flatMap((root) => root.breakdown.byModel),
      byTool: roots.flatMap((root) => root.breakdown.byTool),
      byHostRecordKind: roots.flatMap((root) => root.breakdown.byHostRecordKind),
    },
    hostRecords: { state: 'none' },
    ...rest,
  }
}

/**
 * A conversation with nothing wrong with it. Any test that renders the
 * workspace needs this, because the screen asks about its own health on the
 * way in and a body of the wrong shape throws where the warnings are drawn.
 */
export const HEALTH_CLEAN = {
  readerLag: [],
  notStarted: [],
  stalledRuns: [],
  expiredSuspensions: [],
}

/**
 * A link that opens the screen on the event stream. The screen opens on the
 * chat otherwise, so a test about stream rows asks for the stream this way.
 */
export const ON_EVENTS: Place = { picks: new Map(), lenses: [], wide: false, events: true }
