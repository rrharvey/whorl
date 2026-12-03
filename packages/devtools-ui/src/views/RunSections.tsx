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
  HostRecord,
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
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { partPreview } from '../components/ContentParts.jsx'
import { errorMessage } from '../components/Notice.jsx'
import type { Totals } from '../folds.js'
import { formatCost, formatMs, formatTokens } from '../format.js'

/** One titled block of the side panel. */
export function Section(props: { readonly title: string; readonly children: JSX.Element }) {
  return (
    <div class="insp-sec">
      <h3 class="micro-label insp-sec-title">{props.title}</h3>
      {props.children}
    </div>
  )
}

export function Fact(props: { readonly label: string; readonly children: JSX.Element }) {
  return (
    <div class="fact">
      <span class="fact-label micro-label">{props.label}</span>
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
  /** Tokens and time counted over the run's events on this path. */
  readonly totals: Totals | undefined
  readonly answers: RunAnswers
  /** The host's own records for the conversation. Only this run's are totalled. */
  readonly hostRecords: readonly HostRecord[]
  readonly onResume: OnResume
  /** Open the panel that replays this run under a changed prompt. */
  readonly onTry: (runId: string) => void
}) {
  /** What the host's records under this run say it spent, and how many carry a cost. */
  const hostSpend = (): { readonly usd: number; readonly records: number } => {
    let usd = 0
    let records = 0
    for (const record of props.hostRecords) {
      if (String(record.runId) !== String(props.run.runId) || record.costUsd === undefined) continue
      usd += record.costUsd
      records += 1
    }
    return { usd, records }
  }

  return (
    <>
      <Show when={props.answers.suspended} keyed>
        {(waiting) => (
          <Section title="waiting on a client-side call">
            <ResumePanel runId={String(props.run.runId)} call={waiting} onResume={props.onResume} />
          </Section>
        )}
      </Show>

      <Section title="how it came out">
        <Fact label="outcome">
          <Badge kind={outcomeKind(props.run.outcome)}>{props.run.outcome}</Badge>
        </Fact>
        <For each={runRows(props.run, props.totals)}>
          {(row) => <Fact label={row.label}>{row.value}</Fact>}
        </For>
        <Show when={props.answers.suspendedLoading}>
          <p class="rail-hint">Checking whether the run is waiting on anything…</p>
        </Show>
      </Section>

      <Section title="did the context check out">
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
                <Fact label="rebuilt">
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

      {/* The host's records get their own line, so what whorl priced and what
          the host says it spent never blur into one figure. */}
      <Show when={props.run.metrics.modelCalls > 0 || hostSpend().records > 0}>
        <Section title="what it cost">
          <Show when={props.run.metrics.modelCalls > 0}>
            <Fact label="money">
              <span class="mono">{formatCost(props.run.metrics.cost)}</span>
            </Fact>
            <Show when={props.run.metrics.unpriced > 0}>
              <Fact label="calls with no price">
                <span class="mono">{props.run.metrics.unpriced}</span>
              </Fact>
            </Show>
            <Show when={props.run.metrics.unmetered > 0}>
              <Fact label="calls never metered">
                <span class="mono">{props.run.metrics.unmetered}</span>
              </Fact>
            </Show>
          </Show>
          <Show when={hostSpend().records > 0}>
            <Fact label="host records">
              <span class="mono">
                {formatCost({ currency: 'USD', amount: hostSpend().usd })}
                <span class="dim">
                  {' '}
                  · {hostSpend().records} {hostSpend().records === 1 ? 'record' : 'records'}
                </span>
              </span>
            </Fact>
          </Show>
        </Section>
      </Show>

      <Show when={props.answers.scores} keyed>
        {(rows) => (
          <Section title="how it scored">
            <Show
              when={rows.length > 0}
              fallback={<p class="rail-hint">Nothing has scored this run.</p>}
            >
              <For each={rows}>
                {(score) => (
                  <div class="fact">
                    <span class="fact-label micro-label mono">{score.scorerId}</span>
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

/**
 * The run's own totals, counted over the whole run. The counts come with the
 * timeline. The tokens come from the run's events on the path on screen.
 */
function runRows(
  run: TimelineRun,
  totals: Totals | undefined,
): readonly { label: string; value: string }[] {
  const rows = [
    { label: 'steps', value: String(run.stepCount) },
    { label: 'model calls', value: String(run.modelCalls) },
  ]
  if (run.toolCalls > 0) rows.push({ label: 'tool calls', value: String(run.toolCalls) })
  if (totals !== undefined && totals.modelCalls > 0) {
    rows.push(
      { label: 'tokens sent', value: formatTokens(totals.inputTokens) },
      { label: 'tokens back', value: formatTokens(totals.outputTokens) },
      { label: 'time in the model', value: formatMs(totals.modelMs) },
    )
  }
  const elapsed = runElapsed(run)
  if (elapsed !== undefined) rows.push({ label: 'wall clock', value: formatMs(elapsed) })
  if (run.parentRunId !== undefined) {
    // A compaction or a judge. Another run set this work going. The
    // conversation did not ask for it directly.
    rows.push({ label: 'run inside', value: String(run.parentRunId) })
  }
  return rows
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
