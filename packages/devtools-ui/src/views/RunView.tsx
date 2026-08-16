import type { StepVerification } from '@rharvey/whorl-devtools'
import { createResource, createSignal, For, Match, Show, Switch } from 'solid-js'
import type { Scope } from '../api.js'
import {
  fetchRunCost,
  fetchRunScore,
  fetchRunTrace,
  fetchRunVerify,
  isNotConfigured,
} from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { CostTable } from '../components/CostTable.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'
import { Tabs } from '../components/Tabs.jsx'
import { formatMs, formatTimestamp } from '../format.js'
import { latchTrue } from '../latch.js'
import { routeHref } from '../router.js'
import { outcomeKind } from './RunsTab.jsx'
import { TraceMasterDetail } from './TraceMasterDetail.jsx'
import { TryThings } from './TryThings.jsx'

type RunTab = 'trace' | 'cost' | 'scores' | 'try'

const TABS = [
  { id: 'trace', label: 'Trace' },
  { id: 'cost', label: 'Cost' },
  { id: 'scores', label: 'Scores' },
  { id: 'try', label: 'Try things' },
] as const

function stepDetail(step: StepVerification): string {
  if (step.status === 'match') return `${step.bytes} bytes, ${step.how}`
  if (step.status === 'mismatch')
    return `recorded ${step.recordedHash} vs rebuilt ${step.rebuiltHash}`
  if (step.status === 'unavailable') return step.reason
  return `recorded v${step.recorded} vs this build's v${step.rebuilds}`
}

export function RunView(props: { readonly scope: Scope; readonly runId: string }) {
  const [tab, setTab] = createSignal<RunTab>('trace')

  const [trace] = createResource(
    () => props.scope,
    (scope) => fetchRunTrace(scope, props.runId),
  )
  const [verify] = createResource(
    () => props.scope,
    (scope) => fetchRunVerify(scope, props.runId),
  )
  const costWanted = latchTrue(() => tab() === 'cost')
  const [cost] = createResource(
    () => (costWanted() === undefined ? undefined : props.scope),
    (scope) => fetchRunCost(scope, props.runId),
  )
  const scoresWanted = latchTrue(() => tab() === 'scores')
  const [scores] = createResource(
    () => (scoresWanted() === undefined ? undefined : props.scope),
    async (scope) => (await fetchRunScore(scope, props.runId)).scores,
  )

  return (
    <div class="page">
      <header class="page-header">
        <p class="crumb">
          <a
            href={routeHref({ view: 'conversation', conversationId: props.scope.conversationId })}
            class="mono"
          >
            {props.scope.conversationId}
          </a>
          <span class="dim"> / run</span>
        </p>
        <h1 class="mono">{props.runId}</h1>
        <div class="page-meta">
          <Show when={trace()}>
            {(loaded) => (
              <>
                <Badge kind={outcomeKind(loaded().outcome)}>{loaded().outcome}</Badge>
                <span class="dim">
                  {' '}
                  {loaded().stepCount} steps · {loaded().modelCalls} model calls ·{' '}
                  {loaded().toolCalls} tool calls · {formatMs(loaded().totalMs)} total
                </span>
              </>
            )}
          </Show>
        </div>
      </header>

      <div class="verify-strip">
        <Show
          when={verify.error === undefined}
          fallback={
            <Notice>
              {isNotConfigured(verify.error)
                ? 'Verification unavailable — no renderer configured on this server.'
                : `Verification failed: ${errorMessage(verify.error)}`}
            </Notice>
          }
        >
          <Show when={verify()}>
            {(report) => (
              <>
                <span class="micro-label">context</span>
                <Badge kind={report().status === 'clean' ? 'ok' : 'error'}>{report().status}</Badge>
                <For each={report().steps}>
                  {(step) => (
                    <span class="verify-step" title={stepDetail(step)}>
                      <Badge kind={step.status}>
                        {step.stepIndex}: {step.status}
                      </Badge>
                    </span>
                  )}
                </For>
              </>
            )}
          </Show>
        </Show>
      </div>

      <Tabs tabs={TABS} active={tab()} onSelect={setTab} />

      <Switch>
        <Match when={tab() === 'trace'}>
          <Show when={trace()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <TraceMasterDetail trace={loaded} />}
          </Show>
        </Match>
        <Match when={tab() === 'cost'}>
          <Show when={cost()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <CostTable report={loaded} />}
          </Show>
        </Match>
        <Match when={tab() === 'scores'}>
          <Show when={scores()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => (
              <Show
                when={loaded.length > 0}
                fallback={<Notice>No score rows for this run.</Notice>}
              >
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>scorer</th>
                      <th>state</th>
                      <th>value</th>
                      <th>ts</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={loaded}>
                      {(score) => (
                        <tr>
                          <td class="mono">{score.scorerId}</td>
                          <td>{score.outcome.state}</td>
                          <td class="mono">
                            {score.outcome.state === 'scored'
                              ? score.outcome.value
                              : score.outcome.message}
                          </td>
                          <td class="mono">{formatTimestamp(score.ts)}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
            )}
          </Show>
        </Match>
        <Match when={tab() === 'try'}>
          <TryThings scope={props.scope} runId={props.runId} />
        </Match>
      </Switch>
    </div>
  )
}
