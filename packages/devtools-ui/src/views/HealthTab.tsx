import type { HealthReport } from '@rharvey/whorl-devtools'
import { For, Show } from 'solid-js'
import type { ReaderLagEntry } from '../api.js'
import { Notice } from '../components/Notice.jsx'
import { formatMs } from '../format.js'

function streamLabel(stream: ReaderLagEntry['stream']): string {
  return stream.scope === 'run' ? `run ${stream.runId}` : `conversation ${stream.conversationId}`
}

export function HealthTab(props: { readonly report: HealthReport }) {
  const faults = () => props.report.faults?.filter((record) => record.kind === 'fault')
  return (
    <div class="card-stack">
      <section class="card">
        <h2 class="micro-label">Reader lag</h2>
        <Show when={props.report.readerLag.length > 0} fallback={<p class="dim">No readers.</p>}>
          <table class="data-table">
            <thead>
              <tr>
                <th>reader</th>
                <th>stream</th>
                <th>checkpoint</th>
                <th>tail</th>
                <th>lag</th>
              </tr>
            </thead>
            <tbody>
              <For each={props.report.readerLag}>
                {(lag) => (
                  <tr>
                    <td class="mono">{lag.reader}</td>
                    <td class="mono">{streamLabel(lag.stream)}</td>
                    <td class="mono">{lag.checkpointSeq}</td>
                    <td class="mono">{lag.tailSeq}</td>
                    <td class="mono">{lag.lag}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </section>

      <section class="card">
        <h2 class="micro-label">Stalled runs</h2>
        <Show when={props.report.stalledRuns.length > 0} fallback={<p class="dim">None.</p>}>
          <ul class="plain-list">
            <For each={props.report.stalledRuns}>
              {(run) => (
                <li class="mono">
                  {streamLabel(run.stream)}: last {run.lastType}, {formatMs(run.ageMs)} ago
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>

      <section class="card">
        <h2 class="micro-label">Expired suspensions</h2>
        <Show when={props.report.expiredSuspensions.length > 0} fallback={<p class="dim">None.</p>}>
          <ul class="plain-list">
            <For each={props.report.expiredSuspensions}>
              {(wait) => (
                <li class="mono">
                  {wait.runId} step {wait.stepIndex} ({wait.name}): waited {formatMs(wait.waitedMs)}{' '}
                  of {formatMs(wait.timeoutMs)}
                </li>
              )}
            </For>
          </ul>
        </Show>
      </section>

      <section class="card">
        <h2 class="micro-label">Faults</h2>
        <Show
          when={faults() !== undefined}
          fallback={<Notice>Not configured — no diagnostics file given to this server.</Notice>}
        >
          <Show when={(faults()?.length ?? 0) > 0} fallback={<p class="dim">No faults.</p>}>
            <ul class="plain-list">
              <For each={faults()}>
                {(fault) => (
                  <li class="mono">
                    {fault.severity} at {String(fault.at)}: {fault.detail.kind}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Show>
      </section>
    </div>
  )
}
