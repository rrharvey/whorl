/**
 * What the side panel says about one whole run: how it came out, whether its
 * context checked out, what it cost, how it scored, and what it is waiting on.
 *
 * Each of these is a section, and a section with nothing to say is left out.
 * A run that nothing scored shows no scores heading over an empty space.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  HostRecordsState,
  RunReport,
  RunSlots,
  RunVerification,
  StepRequest,
  StepVerification,
  SuspendedCallView,
  TimelineRun,
} from '@rrharvey/whorl-devtools'
import { createSignal, For, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { ScoreRecord } from '../api.js'
import { isNotConfigured } from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { errorMessage } from '../components/Notice.jsx'
import { formatRollup } from '../format.js'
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
  readonly ok: boolean
  readonly code?: string
  readonly message?: string
}

export type OnResume = (
  runId: string,
  toolCallId: string,
  result: { readonly content: string; readonly isError?: boolean },
) => Promise<ResumeOutcome>

export function RunSections(props: {
  readonly run: TimelineRun
  /** The run's report, from the timeline. Absent from a server that sends none. */
  readonly report: RunReport | undefined
  /** Whether the server could read the host's records into the reports. */
  readonly hostRecordsState: HostRecordsState | undefined
  readonly priceSheet: { readonly version: string; readonly currency: string } | undefined
  readonly answers: RunAnswers
  readonly onResume: OnResume
  /** Open the panel that replays this run under a changed prompt. */
  readonly onTry: (runId: string) => void
}) {
  return (
    <>
      <Show when={props.answers.suspended} keyed>
        {(waiting) => (
          <Section title="waiting on a client-side call">
            <ResumePanel runId={String(props.run.runId)} call={waiting} onResume={props.onResume} />
          </Section>
        )}
      </Show>

      <Show when={props.answers.suspendedLoading}>
        <p class="rail-hint">Checking whether the run is waiting on anything…</p>
      </Show>

      <Section title="context check">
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
      </Section>

      <Show when={props.report} keyed>
        {(report) => (
          <CostSection
            cost={report.cost}
            hostRecordsState={props.hostRecordsState}
            priceSheet={props.priceSheet}
          />
        )}
      </Show>

      <Show when={props.answers.scores} keyed>
        {(rows) => (
          <Section title="scores">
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
          </Section>
        )}
      </Show>

      <button type="button" class="try-open" onClick={() => props.onTry(String(props.run.runId))}>
        try this run again
      </button>
    </>
  )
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
        content: words,
        ...(isError() ? { isError: true } : {}),
      })
      if (outcome.ok) setContent('')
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
