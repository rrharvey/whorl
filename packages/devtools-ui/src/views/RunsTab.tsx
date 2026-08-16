import type { RunListing } from '@rharvey/whorl-devtools'
import { For, Show } from 'solid-js'
import { Badge } from '../components/Badge.jsx'
import { Notice } from '../components/Notice.jsx'
import { formatTimestamp } from '../format.js'
import { routeHref } from '../router.js'

export function outcomeKind(outcome: string): string {
  if (outcome === 'completed') return 'ok'
  if (outcome === 'unfinished') return 'muted'
  return 'error'
}

export function RunsTab(props: {
  readonly conversationId: string
  readonly runs: readonly RunListing[]
}) {
  return (
    <Show when={props.runs.length > 0} fallback={<Notice>No runs in this conversation.</Notice>}>
      <table class="data-table">
        <thead>
          <tr>
            <th>run</th>
            <th>outcome</th>
            <th>parent</th>
            <th>started</th>
            <th>ended</th>
          </tr>
        </thead>
        <tbody>
          <For each={props.runs}>
            {(run) => (
              <tr>
                <td class="mono">
                  <a
                    href={routeHref({
                      view: 'run',
                      conversationId: props.conversationId,
                      runId: run.runId,
                    })}
                  >
                    {run.runId}
                  </a>
                </td>
                <td>
                  <Badge kind={outcomeKind(run.outcome)}>{run.outcome}</Badge>
                </td>
                <td class="mono">{run.parentRunId ?? '—'}</td>
                <td class="mono">{formatTimestamp(run.startedAt)}</td>
                <td class="mono">{formatTimestamp(run.endedAt)}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Show>
  )
}
