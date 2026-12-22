/**
 * The rows about a run as a whole, at the end of its rows in the outline: how
 * it started and ended, where its time went, what it cost, what assembly did
 * beyond the tree, whether its context checks out, how it scored, and what it
 * is waiting on.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { TimelineRun } from '../../../dist/index.js'
import type {
  HostRecordsState,
  TimelineEvent,
  RunReport,
  RunSlots,
  RunVerification,
  StepRequest,
  StepVerification,
  SuspendedCallView,
} from '../../../dist/advanced.js'
import { createSignal, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import type { ResumeAnswer, ScoreRecord } from '../api.js'
import { isNotConfigured } from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { errorMessage } from '../components/Notice.jsx'
import type { Thing } from '../chat.js'
import { JsonView } from '../components/JsonView.jsx'
import { formatExactMs, formatRollup, formatShare, recordedText } from '../format.js'
import type { RunSection } from '../outline.js'
import { Callout, CliFoot, ExactParts } from './pieces.jsx'
import { recordedPart } from '../components/ContentParts.jsx'
import type { ContentSummary } from '../../../dist/advanced.js'
import { costGaps } from '../run-report.js'

/** One titled block of the side panel. */
export function Section(props: { readonly title: string; readonly children: JSX.Element }) {
  return (
    <div class="insp-sec">
      <h3 class="micro-label insp-sec-title">{props.title}</h3>
      {props.children}
    </div>
  )
}

/**
 * One recorded field and its value. The label is the field's own name, set as
 * written and not in capitals, because a name in capitals is no longer the
 * name in the record. `hint` is a plain sentence for the hover.
 */
export function Fact(props: {
  readonly label: string
  readonly hint?: string | undefined
  readonly children: JSX.Element
}) {
  return (
    <div class="fact" title={props.hint}>
      <span class="fact-label mono">{props.label}</span>
      <span class="fact-value">{props.children}</span>
    </div>
  )
}

/** Everything the workspace fetched about the run in the side panel. */
export interface RunAnswers {
  /** The context check. Undefined until it has been asked for. */
  readonly verification: RunVerification | undefined
  readonly verifyLoading: boolean
  readonly verifyError: unknown
  /** Each step's slots and their text. Undefined until it has been asked for, or when the ask failed. */
  readonly slots: RunSlots | undefined
  readonly slotsLoading: boolean
  /** The open model call's request, rebuilt. Undefined until asked for, or when no model call is open. */
  readonly request: StepRequest | undefined
  readonly requestLoading: boolean
  readonly requestError: unknown
  /**
   * The request of the model call before the open one, for the Diff tab.
   * Undefined until that tab asks for it.
   */
  readonly previous: StepRequest | undefined
  readonly previousLoading: boolean
  readonly previousError: unknown
  readonly scores: readonly ScoreRecord[] | undefined
  /** What the run is waiting on, if it is suspended. */
  readonly suspended: SuspendedCallView | undefined
  readonly suspendedLoading: boolean
}

export type ResumeOutcome = {
  readonly status: 'completed' | 'failed' | 'suspended'
  readonly code?: string
  readonly message?: string
}

export type OnResume = (
  runId: string,
  toolCallId: string,
  answer: ResumeAnswer,
) => Promise<ResumeOutcome>

/** One line on what a run-wide row holds, for the row while it is shut. */
export function runSectionSummary(
  section: RunSection,
  report: RunReport | undefined,
  events: readonly TimelineEvent[],
  runId: string,
): string {
  if (section === 'facts') {
    const facts = runFacts(events, runId)
    return [
      facts.runKind === undefined ? '' : `runKind ${facts.runKind}`,
      facts.agent === undefined ? '' : `agent ${facts.agent}`,
      facts.eval === undefined ? '' : 'eval run',
      facts.failure === undefined
        ? ''
        : `run.failed · ${recordedText(facts.failure['code'], '?')} · ${recordedText(facts.failure['message'], '')}`,
      facts.endedBy === undefined ? '' : `endedBy ${facts.endedBy}`,
      facts.cancelled === undefined ? '' : 'run.cancelled',
      facts.pauses.length === 0 ? '' : `${facts.pauses.length} run.paused`,
    ]
      .filter((part) => part !== '')
      .join(' · ')
  }
  if (section === 'time') {
    return report === undefined
      ? ''
      : timeLines(report.time)
          .map((line) => `${line.label} ${formatExactMs(line.ms)}`)
          .join(' · ')
  }
  if (section === 'cost') {
    if (report === undefined) return ''
    const spent = formatRollup(report.cost)
    const gaps = costGaps(report.cost)
    return [spent ?? 'nothing priced', gaps.length === 0 ? '' : `left out: ${gaps.join(', ')}`]
      .filter((part) => part !== '')
      .join(' · ')
  }
  if (section === 'deviations') {
    const found = deviationsOf(events, runId)
    if (found.length === 0) return 'none'
    const kinds = [...new Set(found.map((each) => each.kind))]
    return `${found.length} · ${kinds.join(', ')}`
  }
  if (section === 'waiting') return 'answer the tool the run is waiting on'
  if (section === 'check') return 'rebuilds each request and checks its hash'
  if (section === 'scores') return 'what scorers said about the run'
  return 'replay the run under a changed prompt'
}

/** Recorded content parts, read off a payload. Undefined when there are none. */
function partsOf(value: unknown): readonly ContentSummary[] | undefined {
  if (!Array.isArray(value)) return undefined
  const parts = value.map(recordedPart).filter((part) => part !== undefined)
  return parts.length === 0 ? undefined : parts
}

/** What a run's start and end events record beyond its outcome. */
export function runFacts(
  events: readonly TimelineEvent[],
  runId: string,
): {
  readonly runKind?: string
  readonly agent?: string
  readonly eval?: Record<string, unknown>
  readonly failure?: Record<string, unknown>
  readonly endedBy?: string
  readonly started?: TimelineEvent
  /** The `run.cancelled` payload, with what the model had sent before it stopped. */
  readonly cancelled?: Record<string, unknown>
  /** Each `run.paused`: the step it paused in and the conversation head then. */
  readonly pauses: readonly Record<string, unknown>[]
  /** Each `run.status.changed` about this run, which the conversation's stream carries. */
  readonly statuses: readonly Record<string, unknown>[]
} {
  const own = events.filter((event) => String(event.runId) === runId)
  const cancelled = own.find((event) => event.type === 'run.cancelled')
  const started = own.find((event) => event.type === 'run.started')
  const failed = own.find((event) => event.type === 'run.failed')
  const completed = own.find((event) => event.type === 'run.completed')
  const start = fields(started?.payload)
  const evalBlock = start['eval']
  const endedBy = fields(completed?.payload)['endedBy']
  return {
    ...(typeof start['runKind'] === 'string' ? { runKind: start['runKind'] } : {}),
    ...(typeof start['agent'] === 'string' ? { agent: start['agent'] } : {}),
    ...(typeof evalBlock === 'object' && evalBlock !== null ? { eval: fields(evalBlock) } : {}),
    ...(failed === undefined ? {} : { failure: fields(failed.payload) }),
    ...(typeof endedBy === 'string' ? { endedBy } : {}),
    ...(started === undefined ? {} : { started }),
    ...(cancelled === undefined ? {} : { cancelled: fields(cancelled.payload) }),
    pauses: own
      .filter((event) => event.type === 'run.paused')
      .map((event) => fields(event.payload)),
    statuses: events
      .filter((event) => event.type === 'run.status.changed')
      .map((event) => fields(event.payload))
      .filter((payload) => String(payload['runId']) === runId),
  }
}

/** The body of one run-wide row. */
export function RunSectionBody(props: {
  readonly section: RunSection
  readonly conversationId: string
  readonly run: TimelineRun | undefined
  readonly runId: string
  /** The run's report, from the timeline. Absent from a server that sends none. */
  readonly report: RunReport | undefined
  /** The events of the path on screen. */
  readonly events: readonly TimelineEvent[]
  /** Whether the server could read the host's records into the reports. */
  readonly hostRecordsState: HostRecordsState | undefined
  readonly priceSheet: { readonly version: string; readonly currency: string } | undefined
  readonly answers: RunAnswers
  readonly onResume: OnResume
  /** Open the panel that replays this run under a changed prompt. */
  readonly onTry: (runId: string) => void
  readonly onInspect: (thing: Thing) => void
}) {
  const split = () => (props.report === undefined ? [] : timeLines(props.report.time))
  const elapsed = () => props.report?.time.elapsedMs ?? 0
  const facts = () => runFacts(props.events, props.runId)
  return (
    <div class="tab-body">
      <Switch>
        <Match when={props.section === 'facts'}>
          <Fact label="runId">{props.runId}</Fact>
          <Show when={props.run?.parentRunId} keyed>
            {(parent) => (
              <Fact label="parentRunId" hint="The run that started this one.">
                <button
                  type="button"
                  class="link-button mono"
                  onClick={() => props.onInspect({ kind: 'run', runId: String(parent) })}
                >
                  {String(parent)}
                </button>
              </Fact>
            )}
          </Show>
          <Show when={facts().runKind} keyed>
            {(kind) => <Fact label="runKind">{kind}</Fact>}
          </Show>
          <Show when={facts().agent} keyed>
            {(agent) => <Fact label="agent">{agent}</Fact>}
          </Show>
          <Show when={facts().started?.envelope} keyed>
            {(envelope) => (
              <>
                <Fact label="initiator" hint="Who started the run, off run.started's envelope.">
                  {envelope.initiator}
                </Fact>
                <Fact label="principal" hint="The identity the run acts for.">
                  {envelope.principal}
                </Fact>
                <Fact label="traceId">{envelope.traceId}</Fact>
              </>
            )}
          </Show>
          <Show when={facts().eval} keyed>
            {(provenance) => (
              <JsonView value={provenance} label="eval · where this eval run came from" />
            )}
          </Show>
          <Show when={facts().failure} keyed>
            {(failure) => (
              <Callout kind="bad">
                <span class="mono">run.failed · code {recordedText(failure['code'], '?')}</span>
                <Show when={typeof failure['retriable'] === 'boolean'}>
                  <span class="mono"> · retriable {recordedText(failure['retriable'])}</span>
                </Show>
                <span class="callout-detail">{recordedText(failure['message'], '')}</span>
              </Callout>
            )}
          </Show>
          <Show when={facts().endedBy} keyed>
            {(toolCallId) => (
              <Fact label="endedBy" hint="The tool call whose answer ended the run.">
                <button
                  type="button"
                  class="link-button mono"
                  onClick={() => props.onInspect({ kind: 'tool', toolCallId })}
                >
                  {toolCallId}
                </button>
              </Fact>
            )}
          </Show>
          <Show when={facts().cancelled} keyed>
            {(cancelled) => (
              <div class="req-group">
                <p class="mono req-group-title">
                  run.cancelled · what the model had sent when the run stopped
                </p>
                <Fact label="deltaCount">{recordedText(cancelled['deltaCount'], '—')}</Fact>
                <Show when={typeof cancelled['firstTokenAt'] === 'number'}>
                  <Fact label="firstTokenAt">
                    {new Date(Number(cancelled['firstTokenAt'])).toISOString()}
                  </Fact>
                </Show>
                <Show when={typeof cancelled['lastTokenAt'] === 'number'}>
                  <Fact label="lastTokenAt">
                    {new Date(Number(cancelled['lastTokenAt'])).toISOString()}
                  </Fact>
                </Show>
                <Show
                  when={partsOf(cancelled['parts'])}
                  keyed
                  fallback={<p class="rail-hint">No partial output was recorded.</p>}
                >
                  {(parts) => <ExactParts parts={parts} />}
                </Show>
                <Show
                  when={cancelled['usage']}
                  keyed
                  fallback={<Fact label="usage">not reported</Fact>}
                >
                  {(usage) => <JsonView value={usage} label="usage · as recorded" />}
                </Show>
              </div>
            )}
          </Show>
          <For each={facts().pauses}>
            {(pause) => (
              <Fact
                label="run.paused"
                hint="The run stopped to wait on a client-side call's result or a person's approval."
              >
                stepIndex {recordedText(pause['stepIndex'], '?')} · head{' '}
                {recordedText(pause['head'], '?')}
                {pause['waitingFor'] === undefined
                  ? ''
                  : ` · waitingFor ${recordedText(pause['waitingFor'])}`}
              </Fact>
            )}
          </For>
          <For each={facts().statuses}>
            {(status) => (
              <Fact label="run.status.changed">
                {recordedText(status['status'], '?')}
                {status['toolCallId'] === undefined
                  ? ''
                  : ` · toolCallId ${recordedText(status['toolCallId'])}`}
                {status['waitingFor'] === undefined
                  ? ''
                  : ` · waitingFor ${recordedText(status['waitingFor'])}`}
              </Fact>
            )}
          </For>
          <Show when={props.run} keyed>
            {(run) => (
              <>
                <Fact label="stepCount">{run.stepCount}</Fact>
                <Fact label="modelCalls">{run.modelCalls}</Fact>
                <Fact label="toolCalls">{run.toolCalls}</Fact>
              </>
            )}
          </Show>
        </Match>
        <Match when={props.section === 'waiting'}>
          <Show
            when={props.answers.suspended}
            keyed
            fallback={
              <p class="rail-hint">
                {props.answers.suspendedLoading
                  ? 'Checking whether the run is waiting on anything…'
                  : 'The run is not waiting on anything.'}
              </p>
            }
          >
            {(waiting) => (
              <ResumePanel runId={props.runId} call={waiting} onResume={props.onResume} />
            )}
          </Show>
        </Match>
        <Match when={props.section === 'time'}>
          <Show
            when={split().length > 0}
            fallback={<p class="rail-hint">The server sent no time split for this run.</p>}
          >
            <div class="phasebar" aria-hidden="true">
              <For each={split()}>
                {(part) => (
                  <span
                    class={`phase phase-bucket-${part.key}`}
                    style={{ 'flex-grow': String(Math.max(part.ms, 1)) }}
                    title={`${part.label} · ${formatExactMs(part.ms)}`}
                  />
                )}
              </For>
            </div>
            <table class="ptable">
              <tbody>
                <For each={split()}>
                  {(part) => (
                    <tr title={part.hint}>
                      <td>
                        <span class={`phase-dot phase-bucket-${part.key}`} />
                        {part.label}
                      </td>
                      <td class="num mono">{formatExactMs(part.ms)}</td>
                      <td class="num mono">{formatShare(part.ms, elapsed())}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <Show when={props.report?.time.open === true}>
              <p class="rail-hint">
                The run has not ended. Its open calls are not timed against the clock yet.
              </p>
            </Show>
          </Show>
          <CliFoot
            command={`whorl runs report ${props.runId} --conversation ${props.conversationId}`}
          />
        </Match>
        <Match when={props.section === 'cost'}>
          <Show
            when={props.report}
            keyed
            fallback={<p class="rail-hint">The server sent no report for this run.</p>}
          >
            {(report) => (
              <CostSection
                cost={report.cost}
                hostRecordsState={props.hostRecordsState}
                priceSheet={props.priceSheet}
              />
            )}
          </Show>
          <CliFoot
            command={`whorl runs cost ${props.runId} --conversation ${props.conversationId}`}
          />
        </Match>
        <Match when={props.section === 'deviations'}>
          <Show
            when={deviationsOf(props.events, props.runId).length > 0}
            fallback={
              <p class="rail-hint">
                None. Assembly did nothing in this run that the conversation tree does not imply.
              </p>
            }
          >
            <For each={deviationsOf(props.events, props.runId)}>
              {(deviation) => (
                <p class="req-deviation mono">
                  <Show when={deviation.stepIndex !== undefined}>
                    <button
                      type="button"
                      class="link-button mono"
                      onClick={() =>
                        props.onInspect({
                          kind: 'call',
                          runId: props.runId,
                          stepIndex: deviation.stepIndex ?? 0,
                        })
                      }
                    >
                      step {deviation.stepIndex}
                    </button>{' '}
                  </Show>
                  <span class="mark mark-dev">{deviation.kind}</span> {deviation.rest}
                </p>
              )}
            </For>
          </Show>
        </Match>
        <Match when={props.section === 'check'}>
          <ContextCheck answers={props.answers} />
          <CliFoot
            command={`whorl runs verify ${props.runId} --conversation ${props.conversationId}`}
          />
        </Match>
        <Match when={props.section === 'scores'}>
          <Show when={props.answers.scores} keyed fallback={<p class="rail-hint">Loading…</p>}>
            {(rows) => (
              <Show
                when={rows.length > 0}
                fallback={<p class="rail-hint">Nothing has scored this run.</p>}
              >
                <For each={rows}>
                  {(score) => (
                    <div class="fact">
                      <span class="fact-label mono">{score.scorerId}</span>
                      <span class="fact-value">
                        {score.outcome.state === 'scored'
                          ? score.outcome.value
                          : `${score.outcome.state} — ${score.outcome.message}`}
                      </span>
                    </div>
                  )}
                </For>
              </Show>
            )}
          </Show>
        </Match>
        <Match when={props.section === 'try'}>
          <button type="button" class="try-open" onClick={() => props.onTry(props.runId)}>
            try this run again
          </button>
        </Match>
      </Switch>
    </div>
  )
}

/** Whether every step's rebuilt request has its recorded hash. */
function ContextCheck(props: { readonly answers: RunAnswers }) {
  return (
    <Show
      when={props.answers.verifyError === undefined}
      fallback={
        <p class="rail-hint">
          {isNotConfigured(props.answers.verifyError)
            ? 'No renderer on this server, so the context cannot be rebuilt to check.'
            : `The check could not run: ${errorMessage(props.answers.verifyError)}`}
        </p>
      }
    >
      <Show
        when={props.answers.verification}
        keyed
        fallback={<p class="rail-hint">{props.answers.verifyLoading ? 'Checking…' : ''}</p>}
      >
        {(report) => (
          <>
            <Fact
              label="status"
              hint="clean: every step's rebuilt request has its recorded hash. diverged: one does not. incomplete: a step could not be rebuilt."
            >
              <Badge kind={report.status === 'clean' ? 'ok' : 'error'}>{report.status}</Badge>
            </Fact>
            <For each={report.steps}>
              {(step) => (
                <Fact label={`step ${step.stepIndex}`}>
                  <span title={stepDetail(step)}>
                    <Badge kind={step.status}>{step.status}</Badge>
                  </span>
                </Fact>
              )}
            </For>
          </>
        )}
      </Show>
    </Show>
  )
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/** One thing assembly did in one step that the conversation tree does not imply. */
interface StepDeviation {
  readonly stepIndex: number | undefined
  readonly kind: string
  readonly rest: string
}

/** Every deviation the run's `context.assembled` events recorded, step by step. */
export function deviationsOf(
  events: readonly TimelineEvent[],
  runId: string,
): readonly StepDeviation[] {
  const found: StepDeviation[] = []
  for (const event of events) {
    if (event.runId !== runId || event.type !== 'context.assembled') continue
    const recorded = fields(event.payload)['deviations']
    if (!Array.isArray(recorded)) continue
    for (const deviation of recorded) {
      const { kind, ...rest } = fields(deviation)
      found.push({
        stepIndex: event.stepIndex,
        kind: typeof kind === 'string' ? kind : 'unknown',
        rest: Object.keys(rest).length === 0 ? '' : JSON.stringify(rest),
      })
    }
  }
  return found
}

/** One line of the run's time split, as the server measured it. */
interface TimeLine {
  readonly key: string
  readonly label: string
  readonly hint: string
  readonly ms: number
}

/** The part of a bucket the host's outside calls covered, as a sentence, or nothing. */
function outside(ms: number | undefined): string {
  return ms === undefined || ms === 0
    ? ''
    : ` ${formatExactMs(ms)} of it in the host's outside calls.`
}

/**
 * Where a run's wall clock went, from the server's split. Each millisecond
 * went to the innermost thing that held it, so the lines add up to the run's
 * elapsed time exactly. A line with nothing in it is left out.
 */
function timeLines(time: RunReport['time']): readonly TimeLine[] {
  const { buckets } = time
  const lines: TimeLine[] = [
    {
      key: 'before',
      label: 'before request',
      hint: 'Hooks, slot resolvers, step settings and assembly, before each request went out.',
      ms: buckets.beforeRequest.ms,
    },
    {
      key: 'model',
      label: 'model calls',
      hint: `Request sent to response recorded.${
        buckets.modelCalls.retryWaitMs > 0
          ? ` ${formatExactMs(buckets.modelCalls.retryWaitMs)} of it planned as waits between retries.`
          : ''
      }`,
      ms: buckets.modelCalls.ms,
    },
    {
      key: 'guardrail',
      label: 'reply checks',
      hint: 'The host checking each step’s final text.',
      ms: buckets.guardrail.ms,
    },
    {
      key: 'tools',
      label: 'tool calls',
      hint: `Handlers the host ran, less any run beneath them.${outside(buckets.tools.hostRecordMs)}`,
      ms: buckets.tools.ms,
    },
    {
      key: 'client',
      label: 'waiting on an answer',
      hint: 'Paused for a client-side tool or for approval. This is not counted as active time.',
      ms: buckets.clientWait.ms,
    },
    {
      key: 'subruns',
      label: 'runs beneath',
      hint: 'Runs this run started, such as a compaction or a sub-agent.',
      ms: buckets.subRuns.ms,
    },
    {
      key: 'other',
      label: 'everything else',
      hint: 'Writing events, and any stretch no call covered.',
      ms: buckets.other.ms,
    },
  ]
  return lines.filter((line) => line.ms > 0)
}

/**
 * What the run cost in full, and the parts that add up to it.
 *
 * The total holds the run's own model calls, the host's records of outside
 * calls, and every run beneath it. The parts add up to the total. Whatever the
 * total leaves out is listed under it, because a total with gaps is a floor
 * and not the bill. A failed read of the host's records is said out loud, so
 * a missing figure never reads as a zero.
 */
/**
 * A cost added up: the total, the parts it is made of, the host's records by
 * how each was costed, and what the total leaves out. The run panel shows one
 * run's. The conversation panel shows the whole conversation's, where each
 * part adds up that part of every run.
 */
export function CostSection(props: {
  readonly cost: RunReport['cost']
  readonly hostRecordsState: HostRecordsState | undefined
  readonly priceSheet: { readonly version: string; readonly currency: string } | undefined
  /** What the cost is of. It changes only the hover text. */
  readonly of?: 'run' | 'conversation'
}) {
  const whole = () => props.of ?? 'run'
  const money = (amount: number): string =>
    `${amount.toFixed(6)} ${props.cost.total?.currency ?? ''}`.trim()
  const parts = () =>
    [
      {
        label: 'model calls',
        hint:
          whole() === 'run'
            ? "This run's own model calls, priced by the server's price sheet."
            : "Each run's own model calls, priced by the server's price sheet.",
        amount: props.cost.parts.modelCalls,
      },
      {
        label: 'host records',
        hint: 'Outside calls the host recorded and the price sheet priced, from their tokens or meters.',
        amount: props.cost.parts.hostRecords,
      },
      {
        label: 'host stated',
        hint: 'Amounts the host stated for its outside calls, in US dollars.',
        amount: props.cost.parts.hostStated,
      },
      {
        label: 'runs beneath',
        hint:
          whole() === 'run'
            ? 'Every run this run started, their host records included.'
            : 'Every run another run started, such as a compaction, their host records included.',
        amount: props.cost.parts.subRuns,
      },
    ].filter((part) => part.amount > 0)
  const records = () => props.cost.hostRecords
  const recordCount = () =>
    records().priced + records().stated + records().unpriced + records().uncosted
  const failed = () =>
    props.hostRecordsState?.state === 'failed' ? props.hostRecordsState.message : undefined
  const spent = () => formatRollup(props.cost)
  return (
    <Show when={spent() !== undefined || recordCount() > 0 || failed() !== undefined}>
      <Section title="cost">
        <Fact
          label="total"
          hint={
            whole() === 'run'
              ? "The whole run: its model calls, the host's records and every run beneath."
              : "The whole conversation: every run's model calls, the host's records and every run beneath."
          }
        >
          <span class="mono" classList={{ 'cost-floor': !props.cost.complete }}>
            {spent() ?? '—'}
          </span>
        </Fact>
        <For each={parts()}>
          {(part) => (
            <Fact label={part.label} hint={part.hint}>
              <span class="mono">{money(part.amount)}</span>
            </Fact>
          )}
        </For>
        <Show when={recordCount() > 0}>
          <Fact
            label="records"
            hint={`The host's records under this ${whole()} and the runs beneath, by how each was costed.`}
          >
            <span class="mono">
              {[
                `${records().priced} priced`,
                `${records().stated} stated`,
                records().unpriced > 0 ? `${records().unpriced} unpriced` : '',
                records().uncosted > 0 ? `${records().uncosted} with no cost` : '',
              ]
                .filter((word) => word !== '')
                .join(' · ')}
            </span>
          </Fact>
        </Show>
        <For each={costGaps(props.cost)}>
          {(gap) => (
            <Fact label="left out" hint="The total does not count this, so it is a floor.">
              <span class="cost-floor">{gap}</span>
            </Fact>
          )}
        </For>
        <Show when={failed()} keyed>
          {(message) => (
            <Fact
              label="host records"
              hint="The server asked the host for its records and the host's reader failed. The total leaves them out."
            >
              <span class="cost-floor">could not be read: {message}</span>
            </Fact>
          )}
        </Show>
        <Show
          when={props.cost.total?.priceSheetVersions.join(', ') ?? props.priceSheet?.version}
          keyed
        >
          {(versions) => <Fact label="priceSheetVersion">{versions}</Fact>}
        </Show>
      </Section>
    </Show>
  )
}

/**
 * Answering a run's suspended call from the side panel. The developer types
 * what the client-side tool would have returned. This is what a client-side
 * tool is, with the developer as the client.
 */
function ResumePanel(props: {
  readonly runId: string
  readonly call: SuspendedCallView
  readonly onResume: OnResume
}) {
  const [content, setContent] = createSignal('')
  const [isError, setIsError] = createSignal(false)
  const [sending, setSending] = createSignal(false)
  const [trouble, setTrouble] = createSignal<string | undefined>()

  const submit = async (): Promise<void> => {
    const words = content().trim()
    if (words.length === 0 || sending()) return
    setSending(true)
    setTrouble(undefined)
    try {
      const outcome = await props.onResume(props.runId, props.call.toolCallId, {
        result: { content: words, ...(isError() ? { isError: true } : {}) },
      })
      if (outcome.status !== 'failed') setContent('')
      else setTrouble(outcome.message ?? outcome.code ?? 'refused')
    } catch (error) {
      setTrouble(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  const decide = async (approved: boolean): Promise<void> => {
    if (sending()) return
    setSending(true)
    setTrouble(undefined)
    const reason = content().trim()
    try {
      const outcome = await props.onResume(props.runId, props.call.toolCallId, {
        decision: !approved && reason.length > 0 ? { approved, reason } : { approved },
      })
      if (outcome.status !== 'failed') setContent('')
      else setTrouble(outcome.message ?? outcome.code ?? 'refused')
    } catch (error) {
      setTrouble(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <Fact label="tool">
        <span class="mono">{props.call.name}</span>
      </Fact>
      <Fact label="arguments">
        <span class="mono">{partPreview([props.call.arguments])}</span>
      </Fact>
      <Fact label="waitingFor">
        <span class="mono">{props.call.waitingFor}</span>
      </Fact>
      <Show when={props.call.waitingFor === 'approval'}>
        <form
          class="resume-form"
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault()
            void decide(true)
          }}
        >
          <textarea
            class="composer-text"
            rows="2"
            placeholder="Why you decline it, if you do. The model reads this…"
            value={content()}
            onInput={(input) => setContent(input.currentTarget.value)}
          />
          <button type="submit" disabled={sending()}>
            {sending() ? 'Sending…' : 'Approve'}
          </button>
          <button type="button" disabled={sending()} onClick={() => void decide(false)}>
            Decline
          </button>
          <Show when={trouble()} keyed>
            {(words) => <p class="composer-trouble">{words}</p>}
          </Show>
        </form>
      </Show>
      <Show when={props.call.waitingFor === 'result'}>
        <form
          class="resume-form"
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault()
            void submit()
          }}
        >
          <textarea
            class="composer-text"
            rows="2"
            placeholder="What the tool would have returned…"
            value={content()}
            onInput={(input) => setContent(input.currentTarget.value)}
          />
          <label class="resume-error-toggle">
            <input
              type="checkbox"
              checked={isError()}
              onChange={(toggle) => setIsError(toggle.currentTarget.checked)}
            />
            this is a refusal, not a result
          </label>
          <button type="submit" disabled={sending() || content().trim().length === 0}>
            {sending() ? 'Sending…' : 'Answer'}
          </button>
          <Show when={trouble()} keyed>
            {(words) => <p class="composer-trouble">{words}</p>}
          </Show>
        </form>
      </Show>
    </>
  )
}

/** How long the run took end to end, where both ends were recorded. */
export function runElapsed(run: TimelineRun): number | undefined {
  if (run.startedAt === undefined || run.endedAt === undefined) return undefined
  return run.endedAt - run.startedAt
}

/** What one step's check has to say, kept to the hover so the column stays short. */
function stepDetail(step: StepVerification): string {
  if (step.status === 'match') return `${step.bytes} bytes, ${step.how}`
  if (step.status === 'mismatch')
    return `recorded ${step.recordedHash} vs rebuilt ${step.rebuiltHash}`
  if (step.status === 'unavailable') return step.reason
  return `recorded v${step.recorded} vs this build's v${step.rebuilds}`
}
