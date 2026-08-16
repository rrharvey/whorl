/**
 * One screen per conversation, no tabs: the canvas draws the message graph
 * with every run's activity inline, and the rail stacks the inspector, map,
 * cost, and health next to it. Each rail section loads and fails on its
 * own, so a broken health probe cannot take the conversation down with it.
 */

import type { HealthReport } from '@rharvey/whorl-devtools'
import type { JSX, Resource } from 'solid-js'
import { createResource, For, Show } from 'solid-js'
import type { ReaderLagEntry, Scope } from '../api.js'
import {
  fetchConversationCost,
  fetchConversationRuns,
  fetchConversationTree,
  fetchHealth,
} from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { CostTable } from '../components/CostTable.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'
import { formatMs } from '../format.js'
import { ConversationWorkspace } from './ConversationWorkspace.jsx'

function RailData<T>(props: {
  readonly label: string
  readonly data: Resource<T>
  readonly children: (value: T) => JSX.Element
}) {
  return (
    <section class="rail-section">
      <h2 class="micro-label">{props.label}</h2>
      <Show
        when={props.data.error === undefined}
        fallback={<Notice>{errorMessage(props.data.error)}</Notice>}
      >
        <Show when={props.data()} keyed fallback={<p class="dim">Loading…</p>}>
          {(value) => props.children(value)}
        </Show>
      </Show>
    </section>
  )
}

function streamLabel(stream: ReaderLagEntry['stream']): string {
  return stream.scope === 'run' ? `run ${stream.runId}` : `conversation ${stream.conversationId}`
}

function HealthLines(props: { readonly report: HealthReport }) {
  const lagging = () => props.report.readerLag.filter((entry) => entry.lag > 0)
  const faults = () => props.report.faults?.filter((record) => record.kind === 'fault')
  return (
    <ul class="rail-lines">
      <li>
        readers behind: {lagging().length} of {props.report.readerLag.length}
      </li>
      <For each={lagging()}>
        {(entry) => (
          <li class="rail-sub bad mono">
            {entry.reader} — {entry.lag} behind on {streamLabel(entry.stream)}
          </li>
        )}
      </For>
      <li>stalled runs: {props.report.stalledRuns.length}</li>
      <For each={props.report.stalledRuns}>
        {(run) => (
          <li class="rail-sub bad mono">
            {streamLabel(run.stream)} — last {run.lastType}, {formatMs(run.ageMs)} ago
          </li>
        )}
      </For>
      <li>expired waits: {props.report.expiredSuspensions.length}</li>
      <For each={props.report.expiredSuspensions}>
        {(wait) => (
          <li class="rail-sub bad mono">
            {wait.runId} step {wait.stepIndex} ({wait.name}) — waited {formatMs(wait.waitedMs)} of{' '}
            {formatMs(wait.timeoutMs)}
          </li>
        )}
      </For>
      <Show when={faults()} keyed fallback={<li class="dim">faults: not configured</li>}>
        {(records) => (
          <>
            <li>faults: {records.length}</li>
            <For each={records}>
              {(fault) => (
                <li class="rail-sub bad mono">
                  {fault.severity} at {String(fault.at)}: {fault.detail.kind}
                </li>
              )}
            </For>
          </>
        )}
      </Show>
    </ul>
  )
}

export function ConversationView(props: { readonly scope: Scope }) {
  const [tree] = createResource(
    () => props.scope,
    (scope) => fetchConversationTree(scope),
  )
  const [runs] = createResource(
    () => props.scope,
    async (scope) => (await fetchConversationRuns(scope)).runs,
  )
  const [cost] = createResource(
    () => props.scope,
    (scope) => fetchConversationCost(scope),
  )
  const [health] = createResource(
    () => props.scope,
    (scope) => fetchHealth(scope),
  )
  // Reading an errored resource throws; the canvas can still render the
  // messages with no runs, so a failed runs fetch becomes an empty list
  // plus the notice in the rail.
  const runList = () => (runs.error === undefined ? (runs() ?? []) : [])

  return (
    <div class="page page-fill">
      <header class="page-header">
        <h1 class="mono">{props.scope.conversationId}</h1>
        <div class="page-meta">
          <Show when={tree()}>
            {(loaded) => (
              <>
                <span class="dim">head</span> <span class="mono">{loaded().head ?? '—'}</span>
                <Show when={loaded().branches.length > 0}>
                  <span class="dim"> · {loaded().branches.length} branches</span>
                </Show>
                <Show when={loaded().deleted}>
                  {' '}
                  <Badge kind="error">deleted</Badge>
                </Show>
              </>
            )}
          </Show>
        </div>
      </header>

      <Show when={tree()} keyed fallback={<p class="dim">Loading…</p>}>
        {(loaded) => (
          <ConversationWorkspace scope={props.scope} tree={loaded} runs={runList()}>
            <Show when={runs.error !== undefined}>
              <section class="rail-section">
                <h2 class="micro-label">Runs</h2>
                <Notice>{errorMessage(runs.error)}</Notice>
              </section>
            </Show>
            <RailData label="Cost" data={cost}>
              {(report) => <CostTable report={report} />}
            </RailData>
            <RailData label="Health" data={health}>
              {(report) => <HealthLines report={report} />}
            </RailData>
          </ConversationWorkspace>
        )}
      </Show>
    </div>
  )
}
