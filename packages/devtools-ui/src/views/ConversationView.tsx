import { createResource, createSignal, Match, Show, Switch } from 'solid-js'
import type { Scope } from '../api.js'
import {
  fetchConversationCost,
  fetchConversationRuns,
  fetchConversationTree,
  fetchHealth,
} from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { CostTable } from '../components/CostTable.jsx'
import { Tabs } from '../components/Tabs.jsx'
import { latchTrue } from '../latch.js'
import { ConversationTree } from './ConversationTree.jsx'
import { HealthTab } from './HealthTab.jsx'
import { RunsTab } from './RunsTab.jsx'

export type ConversationTab = 'tree' | 'runs' | 'cost' | 'health'

const TABS = [
  { id: 'tree', label: 'Tree' },
  { id: 'runs', label: 'Runs' },
  { id: 'cost', label: 'Cost' },
  { id: 'health', label: 'Health' },
] as const

export function ConversationView(props: {
  readonly scope: Scope
  readonly initialTab: ConversationTab
}) {
  // props.initialTab is read once on purpose — the whole view is recreated
  // per route change, so it never moves after that.
  const [tab, setTab] = createSignal<ConversationTab>(props.initialTab)

  // The tree also feeds the header (head node, deleted, branch count), so
  // it loads regardless of the active tab.
  const [tree] = createResource(
    () => props.scope,
    (scope) => fetchConversationTree(scope),
  )
  const runsWanted = latchTrue(() => tab() === 'runs')
  const [runs] = createResource(
    () => (runsWanted() === undefined ? undefined : props.scope),
    async (scope) => (await fetchConversationRuns(scope)).runs,
  )
  const costWanted = latchTrue(() => tab() === 'cost')
  const [cost] = createResource(
    () => (costWanted() === undefined ? undefined : props.scope),
    (scope) => fetchConversationCost(scope),
  )
  const healthWanted = latchTrue(() => tab() === 'health')
  const [health] = createResource(
    () => (healthWanted() === undefined ? undefined : props.scope),
    (scope) => fetchHealth(scope),
  )

  return (
    <div class="page">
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

      <Tabs tabs={TABS} active={tab()} onSelect={setTab} />

      <Switch>
        <Match when={tab() === 'tree'}>
          <Show when={tree()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <ConversationTree tree={loaded} />}
          </Show>
        </Match>
        <Match when={tab() === 'runs'}>
          <Show when={runs()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <RunsTab conversationId={props.scope.conversationId} runs={loaded} />}
          </Show>
        </Match>
        <Match when={tab() === 'cost'}>
          <Show when={cost()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <CostTable report={loaded} />}
          </Show>
        </Match>
        <Match when={tab() === 'health'}>
          <Show when={health()} keyed fallback={<p class="dim">Loading…</p>}>
            {(loaded) => <HealthTab report={loaded} />}
          </Show>
        </Match>
      </Switch>
    </div>
  )
}
