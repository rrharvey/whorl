/**
 * One screen per conversation, no tabs: the recorded event stream on the left,
 * and what the selected event holds on the right.
 */

import type { ConversationTimeline, ConversationTreeView } from '@rharvey/whorl-devtools'
import { createResource, Show } from 'solid-js'
import type { Scope } from '../api.js'
import { fetchConversationTimeline, fetchConversationTree } from '../api.js'
import { Badge } from '../components/Badge.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'
import { StreamWorkspace } from './StreamWorkspace.jsx'

/** Both fetches, once both have landed — the workspace needs the pair. */
function both(
  tree: ConversationTreeView | undefined,
  timeline: ConversationTimeline | undefined,
): { readonly tree: ConversationTreeView; readonly timeline: ConversationTimeline } | undefined {
  if (tree === undefined || timeline === undefined) return undefined
  return { tree, timeline }
}

export function ConversationView(props: { readonly scope: Scope }) {
  const [tree] = createResource(
    () => props.scope,
    (scope) => fetchConversationTree(scope),
  )
  const [timeline] = createResource(
    () => props.scope,
    (scope) => fetchConversationTimeline(scope),
  )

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

      <Show
        when={tree.error === undefined && timeline.error === undefined}
        fallback={<Notice>{errorMessage(tree.error ?? timeline.error)}</Notice>}
      >
        <Show when={both(tree(), timeline())} keyed fallback={<p class="dim">Loading…</p>}>
          {(loaded) => <StreamWorkspace tree={loaded.tree} timeline={loaded.timeline} />}
        </Show>
      </Show>
    </div>
  )
}
