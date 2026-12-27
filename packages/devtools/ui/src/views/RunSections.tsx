/**
 * The rows about a run as a whole: who started it and when, where its time
 * went, where its money went, and the answer it is waiting for.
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
  SuspendedCallView,
} from '../../../dist/advanced.js'
import { createSignal, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import type { ResumeAnswer } from '../api.js'
import { partPreview } from '../components/ContentParts.jsx'
import type { Thing } from '../chat.js'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime } from '../event-detail.js'
import { fieldWords } from '../field-words.js'
import {
  formatExactMs,
  formatMoney,
  formatRollup,
  formatShare,
  formatTook,
  recordedText,
} from '../format.js'
import type { RunSection } from '../outline.js'
import type { Deviation } from '../row-words.js'
import { Callout, CliFoot, ExactParts } from './pieces.jsx'
import { recordedPart } from '../components/ContentParts.jsx'
import type { ContentSummary } from '../../../dist/advanced.js'
import { costGaps } from '../run-report.js'

/** One titled block of the side panel. */
export function Section(props: {
  /** Left out where the row above already says what this is. */
  readonly title?: string | undefined
  readonly children: JSX.Element
}) {
  return (
    <div class="insp-sec">
      <Show when={props.title} keyed>
        {(title) => <h3 class="micro-label insp-sec-title">{title}</h3>}
      </Show>
      {props.children}
    </div>
  )
}

/**
 * One fact and its value. A `label` shows as given. A `field` is the name of a
 * recorded field: it shows in plain words, and the hover ends with the name, so
 * a developer can still search for it. `hint` is a plain sentence for the hover.
 */
export function Fact(
  props: {
    readonly hint?: string | undefined
    readonly children: JSX.Element
  } & (
    | { readonly label: string; readonly field?: undefined }
    | { readonly field: string; readonly label?: undefined }
  ),
) {
  const hover = () =>
    [props.hint, props.field === undefined ? undefined : `Recorded as ${props.field}.`]
      .filter((part) => part !== undefined)
      .join(' ')
  return (
    <div class="fact" title={hover() === '' ? undefined : hover()}>
      <span class="fact-label">
        {props.field === undefined ? props.label : fieldWords(props.field)}
      </span>
      <span class="fact-value">{props.children}</span>
    </div>
  )
}

/** What the record says of a part besides its text: its type, tags and hash. */
export function PartFact(props: { readonly part: ContentSummary; readonly label: string }) {
  return (
    <Fact
      label={props.label}
      hint="The media type, the content tags and the hash the record gives this text. No tags means restricted: the strictest handling applies."
    >
      {props.part.mediaType} · tags{' '}
      {props.part.tags.length === 0 ? 'none (restricted)' : props.part.tags.join(', ')} ·{' '}
      {props.part.hash}
    </Fact>
  )
}

/** Everything the workspace fetched about the run in the side panel. */
export interface RunAnswers {
  /** Whether each request, built again, has its recorded hash. Undefined until checked, or when it could not be. */
  readonly verification: RunVerification | undefined
  /** Each step's slots and their text. Undefined until it has been asked for, or when the ask failed. */
  readonly slots: RunSlots | undefined
  readonly slotsLoading: boolean
  /** The open model call's request, rebuilt. Undefined until asked for, or when no model call is open. */
  readonly request: StepRequest | undefined
  readonly requestLoading: boolean
  readonly requestError: unknown
  /**
   * The request of the model call before the open one, to compare with.
   * Undefined until the section that compares them asks for it.
   */
  readonly previous: StepRequest | undefined
  readonly previousLoading: boolean
  readonly previousError: unknown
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
    const { started } = facts
    return [
      started === undefined
        ? ''
        : `started by ${started.envelope.principal} at ${clockTime(started.ts).slice(0, 8)} UTC`,
      facts.eval === undefined ? '' : 'an eval run',
      facts.endedBy === undefined ? '' : 'a tool ended it',
      facts.pauses.length === 0
        ? ''
        : `paused ${facts.pauses.length === 1 ? 'once' : `${facts.pauses.length} times`}`,
    ]
      .filter((part) => part !== '')
      .join(' · ')
  }
  if (section === 'time') {
    return report === undefined
      ? ''
      : timeLines(report.time)
          .toSorted((a, b) => b.ms - a.ms)
          .map((line) => `${line.label} ${formatTook(line.ms)}`)
          .join(' · ')
  }
  if (section === 'cost') {
    if (report === undefined) return ''
    const currency = report.cost.total?.currency
    const gaps = costGaps(report.cost)
    return [
      currency === undefined
        ? 'nothing here has a price'
        : [
            { label: 'model calls', amount: report.cost.parts.modelCalls },
            {
              label: 'outside calls',
              amount: report.cost.parts.hostRecords + report.cost.parts.hostStated,
            },
            { label: 'runs beneath', amount: report.cost.parts.subRuns },
          ]
            .filter((part) => part.amount > 0)
            .toSorted((a, b) => b.amount - a.amount)
            .map((part) => `${part.label} ${formatMoney(part.amount, currency)}`)
            .join(' · '),
      gaps.length === 0 ? '' : `left out: ${gaps.join(', ')}`,
    ]
      .filter((part) => part !== '')
      .join(' · ')
  }
  return 'answer the tool call the run stopped for'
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

/** One status a run had, with the call it waited on when it was paused. */
function statusWords(status: Readonly<Record<string, unknown>>): string {
  const about = [
    status['waitingFor'] === undefined ? '' : `for ${recordedText(status['waitingFor'])}`,
    status['toolCallId'] === undefined ? '' : `on call ${recordedText(status['toolCallId'])}`,
  ].filter((part) => part !== '')
  const word = recordedText(status['status'], '?')
  return about.length === 0 ? word : `${word} (${about.join(' ')})`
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
  readonly onInspect: (thing: Thing) => void
}) {
  const split = () => (props.report === undefined ? [] : timeLines(props.report.time))
  const elapsed = () => props.report?.time.elapsedMs ?? 0
  const facts = () => runFacts(props.events, props.runId)
  return (
    <div class="tab-body">
      <Switch>
        <Match when={props.section === 'facts'}>
          <Fact field="runId">{props.runId}</Fact>
          <Show when={props.run?.parentRunId} keyed>
            {(parent) => (
              <Fact field="parentRunId" hint="The run that started this one.">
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
            {(kind) => <Fact field="runKind">{kind}</Fact>}
          </Show>
          <Show when={facts().agent} keyed>
            {(agent) => <Fact label="agent">{agent}</Fact>}
          </Show>
          <Show when={facts().started?.envelope} keyed>
            {(envelope) => (
              <>
                <Fact field="initiator" hint="Who started the run.">
                  {envelope.initiator}
                </Fact>
                <Fact field="principal" hint="The identity the run acts for.">
                  {envelope.principal}
                </Fact>
                <Fact field="traceId">{envelope.traceId}</Fact>
              </>
            )}
          </Show>
          <Show when={facts().eval} keyed>
            {(provenance) => <JsonView value={provenance} label="where this eval run came from" />}
          </Show>
          <Show when={facts().failure} keyed>
            {(failure) => (
              <Callout kind="bad">
                <span class="mono">failed · code {recordedText(failure['code'], '?')}</span>
                <Show when={typeof failure['retriable'] === 'boolean'}>
                  <span class="mono"> · worth retrying: {recordedText(failure['retriable'])}</span>
                </Show>
                <span class="callout-detail">{recordedText(failure['message'], '')}</span>
              </Callout>
            )}
          </Show>
          <Show when={facts().endedBy} keyed>
            {(toolCallId) => (
              <Fact field="endedBy" hint="The tool call whose answer ended the run.">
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
                <p class="mono req-group-title">what the model had sent when the run stopped</p>
                <Fact field="deltaCount">{recordedText(cancelled['deltaCount'], '—')}</Fact>
                <Show when={typeof cancelled['firstTokenAt'] === 'number'}>
                  <Fact field="firstTokenAt">
                    {new Date(Number(cancelled['firstTokenAt'])).toISOString()}
                  </Fact>
                </Show>
                <Show when={typeof cancelled['lastTokenAt'] === 'number'}>
                  <Fact field="lastTokenAt">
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
                  fallback={<Fact field="usage">not reported</Fact>}
                >
                  {(usage) => <JsonView value={usage} label="tokens, as recorded" />}
                </Show>
              </div>
            )}
          </Show>
          <For each={facts().pauses}>
            {(pause) => (
              <Fact
                label="paused"
                hint="The run stopped to wait on a client-side call's result or a person's approval."
              >
                at step {recordedText(pause['stepIndex'], '?')} · after message{' '}
                {recordedText(pause['head'], '?')}
                {pause['waitingFor'] === undefined
                  ? ''
                  : ` · waiting for ${recordedText(pause['waitingFor'])}`}
              </Fact>
            )}
          </For>
          <Show when={facts().statuses.length > 0}>
            <Fact
              label="went through"
              hint="Each status the run had, in order, from its run.status.changed events."
            >
              {facts().statuses.map(statusWords).join(', then ')}
            </Fact>
          </Show>
          <Show when={props.run} keyed>
            {(run) => (
              <>
                <Fact field="stepCount">{run.stepCount}</Fact>
                <Fact field="modelCalls">{run.modelCalls}</Fact>
                <Fact field="toolCalls">{run.toolCalls}</Fact>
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
      </Switch>
    </div>
  )
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/** One thing Whorl did to a step's request, with the step it did it in. */
export interface StepDeviation {
  readonly stepIndex: number | undefined
  readonly deviation: Deviation
}

/** Every deviation the path's `context.assembled` events recorded, by run, step by step. */
export function deviationsByRun(
  events: readonly TimelineEvent[],
): ReadonlyMap<string, readonly StepDeviation[]> {
  const found = new Map<string, StepDeviation[]>()
  for (const event of events) {
    if (event.runId === undefined || event.type !== 'context.assembled') continue
    const recorded = fields(event.payload)['deviations']
    if (!Array.isArray(recorded)) continue
    for (const each of recorded) {
      const { kind, ...rest } = fields(each)
      const listed = found.get(String(event.runId)) ?? []
      found.set(String(event.runId), listed)
      listed.push({
        stepIndex: event.stepIndex,
        deviation: { ...rest, kind: typeof kind === 'string' ? kind : 'unknown' },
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

/** The part of a bucket that outside calls covered, as a sentence, or nothing. */
function outside(ms: number | undefined): string {
  return ms === undefined || ms === 0 ? '' : ` ${formatExactMs(ms)} of it in outside calls.`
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
      label: 'getting requests ready',
      hint: 'Your hooks and slot resolvers, and Whorl putting each request together.',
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
      hint: 'Your guardrails reading each step’s final text.',
      ms: buckets.guardrail.ms,
    },
    {
      key: 'tools',
      label: 'tool calls',
      hint: `Your tools running, less any run beneath them.${outside(buckets.tools.hostRecordMs)}`,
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
      hint: 'Whorl writing events, and any stretch no call covered.',
      ms: buckets.other.ms,
    },
  ]
  return lines.filter((line) => line.ms > 0)
}

/** One part of a cost: what it was spent on, and the amount. */
interface CostPart {
  readonly label: string
  readonly hint: string
  readonly amount: number
}

/** The parts a cost adds up from, without the empty ones. */
function costParts(cost: RunReport['cost'], of: 'run' | 'conversation'): readonly CostPart[] {
  const parts: CostPart[] = [
    {
      label: 'model calls',
      hint:
        of === 'run'
          ? "This run's own model calls, priced by the server's price sheet."
          : "Each run's own model calls, priced by the server's price sheet.",
      amount: cost.parts.modelCalls,
    },
    {
      label: 'outside calls',
      hint: 'Outside calls your code recorded and the price sheet priced, from their tokens or meters.',
      amount: cost.parts.hostRecords,
    },
    {
      label: 'outside calls, your amounts',
      hint: 'Outside calls your code gave an amount for, in US dollars.',
      amount: cost.parts.hostStated,
    },
    {
      label: 'runs beneath',
      hint:
        of === 'run'
          ? 'Every run this run started, their outside calls included.'
          : 'Every run another run started, such as a compaction, their outside calls included.',
      amount: cost.parts.subRuns,
    },
  ]
  return parts.filter((part) => part.amount > 0)
}

/**
 * A cost added up: the total, the parts it is made of, the outside calls by
 * how each was costed, and what the total leaves out. A run's row shows one
 * run's. The conversation row shows the whole conversation's, where each part
 * adds up that part of every run.
 *
 * What the total leaves out is listed under it, because a total with gaps is
 * a floor and not the bill. A failed read of the outside calls is said out
 * loud, so a missing figure never reads as a zero.
 */
export function CostSection(props: {
  readonly cost: RunReport['cost']
  readonly hostRecordsState: HostRecordsState | undefined
  readonly priceSheet: { readonly version: string; readonly currency: string } | undefined
  /** What the cost is of. A run's row already says "Cost", so it has no heading. */
  readonly of?: 'run' | 'conversation'
}) {
  const whole = () => props.of ?? 'run'
  const money = (amount: number): string =>
    `${amount.toFixed(6)} ${props.cost.total?.currency ?? ''}`.trim()
  const parts = () => costParts(props.cost, whole())
  const records = () => props.cost.hostRecords
  const recordCount = () =>
    records().priced + records().stated + records().unpriced + records().uncosted
  const failed = () =>
    props.hostRecordsState?.state === 'failed' ? props.hostRecordsState.message : undefined
  const spent = () => formatRollup(props.cost)
  return (
    <Show when={spent() !== undefined || recordCount() > 0 || failed() !== undefined}>
      <Section title={whole() === 'conversation' ? 'cost' : undefined}>
        <Fact
          label="total"
          hint={
            whole() === 'run'
              ? 'The whole run: its model calls, its outside calls and every run beneath.'
              : "The whole conversation: every run's model calls, outside calls and runs beneath."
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
            label="how many outside calls"
            hint={`The outside calls under this ${whole()} and the runs beneath, by how each was costed.`}
          >
            <span class="mono">
              {[
                records().priced > 0 ? `${records().priced} priced` : '',
                records().stated > 0 ? `${records().stated} with your amount` : '',
                records().unpriced > 0 ? `${records().unpriced} with no price` : '',
                records().uncosted > 0 ? `${records().uncosted} with nothing to price` : '',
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
              label="outside calls"
              hint="The server asked your code for its records of outside calls and got an error. The total leaves them out."
            >
              <span class="cost-floor">could not be read: {message}</span>
            </Fact>
          )}
        </Show>
        <Show
          when={props.cost.total?.priceSheetVersions.join(', ') ?? props.priceSheet?.version}
          keyed
        >
          {(versions) => <Fact field="priceSheetVersion">{versions}</Fact>}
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
      <Fact field="waitingFor">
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
