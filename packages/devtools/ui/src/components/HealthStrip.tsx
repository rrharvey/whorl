/**
 * What is wrong with this conversation that its own event stream cannot show.
 *
 * Three things go wrong without an event to mark them, because none of them is
 * something the framework saw happen: a suspension whose deadline passed, a run
 * that stopped in the middle of a model call, and a projection that has not
 * folded to the end yet. A projection the host named that never saved a place
 * gets its own "not started" row, because nothing says it ever ran and calling
 * it behind would be a false alarm. A deadline passing is not an event. Nothing writes a
 * record saying "and then nothing else happened". So these are questions asked
 * of the log, not rows read out of it.
 *
 * Silent when there is nothing to say. No strip means the check ran and found
 * all three clean — being told that every time would train the reader to stop
 * looking at the place the warnings appear.
 *
 * The lag rows are here for a second reason worth stating: when a run's cost
 * reads as nothing, that is either a run that spent nothing or a metrics
 * projection that has not folded it yet, and only this can tell you which.
 */

import type { HealthReport } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import { formatTook } from '../format.js'

/** The lag rows worth showing: a reader that is caught up is not news. */
const behind = (report: HealthReport): readonly HealthReport['readerLag'][number][] =>
  report.readerLag.filter((reader) => reader.lag > 0)

/**
 * The readers the host named that have never saved a place. A server older
 * than this field sends none, so a missing list reads as an empty one.
 */
const notStarted = (report: HealthReport): readonly string[] =>
  (report as Partial<HealthReport>).notStarted ?? []

/** Whether anything here is worth a row at all. */
export function healthQuiet(report: HealthReport | undefined): boolean {
  if (report === undefined) return true
  return (
    report.expiredSuspensions.length === 0 &&
    report.stalledRuns.length === 0 &&
    behind(report).length === 0 &&
    notStarted(report).length === 0
  )
}

export function HealthStrip(props: {
  readonly report: HealthReport | undefined
  /** Names a run the way the rest of the screen does, so a warning reads as "run 3". */
  readonly runLabel: (runId: string) => string
}) {
  return (
    <Show when={healthQuiet(props.report) ? undefined : props.report} keyed>
      {(report) => (
        <div class="health-strip">
          <For each={report.expiredSuspensions}>
            {(wait) => (
              <p class="health-row">
                <span class="badge badge-error">waiting</span> run{' '}
                {props.runLabel(String(wait.runId))} is still waiting on{' '}
                <span class="mono">{wait.name}</span> after {formatTook(wait.waitedMs)}, past its{' '}
                {formatTook(wait.timeoutMs)} limit.
              </p>
            )}
          </For>

          <For each={report.stalledRuns}>
            {(run) => (
              <p class="health-row">
                <span class="badge badge-error">stalled</span> run{' '}
                {run.stream.scope === 'run' ? props.runLabel(String(run.stream.runId)) : '—'}{' '}
                stopped at <span class="mono">{run.lastType}</span> {formatTook(run.ageMs)} ago and
                wrote nothing since.
              </p>
            )}
          </For>

          <For each={behind(report)}>
            {(reader) => (
              <p class="health-row">
                <span class="badge badge-muted">behind</span> the{' '}
                <span class="mono">{reader.reader}</span> projection has {reader.lag} record
                {reader.lag === 1 ? '' : 's'} left to fold, so what it feeds may read low.
              </p>
            )}
          </For>

          <For each={notStarted(report)}>
            {(reader) => (
              <p class="health-row">
                <span class="badge badge-muted">not started</span> the{' '}
                <span class="mono">{reader}</span> projection has not saved a place on this
                conversation yet, so what it feeds may be empty.
              </p>
            )}
          </For>
        </div>
      )}
    </Show>
  )
}
