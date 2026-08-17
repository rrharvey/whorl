/**
 * One screen per conversation, no tabs: the recorded event stream on the left,
 * and what the selected event holds on the right.
 *
 * The page's own header belongs to the workspace, because what sits in it —
 * the lenses over the stream — is the stream's. All this holds is the header
 * shown while there is no stream yet.
 */

import type { ConversationTimeline, ConversationTreeView } from '@rharvey/whorl-devtools'
import { createResource, Show } from 'solid-js'
import type { Scope } from '../api.js'
import { fetchConversationTimeline, fetchConversationTree } from '../api.js'
import { errorMessage, Notice } from '../components/Notice.jsx'
import type { Place } from '../router.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

/** Both fetches, once both have landed — the workspace needs the pair. */
function both(
  tree: ConversationTreeView | undefined,
  timeline: ConversationTimeline | undefined,
): { readonly tree: ConversationTreeView; readonly timeline: ConversationTimeline } | undefined {
  if (tree === undefined || timeline === undefined) return undefined
  return { tree, timeline }
}

export function ConversationView(props: {
  readonly scope: Scope
  /** Where in the stream the URL says to open, if it says anything. */
  readonly place: Place | undefined
}) {
  const [tree] = createResource(
    () => props.scope,
    (scope) => fetchConversationTree(scope),
  )
  const [timeline] = createResource(
    () => props.scope,
    (scope) => fetchConversationTimeline(scope),
  )

  /** Says which conversation this is while there is nothing else to say. */
  const Waiting = () => (
    <header class="page-header">
      <div class="page-title">
        <h1 class="mono">{props.scope.conversationId}</h1>
      </div>
    </header>
  )

  return (
    <div class="page page-fill">
      <Show
        when={tree.error === undefined && timeline.error === undefined}
        fallback={
          <>
            <Waiting />
            <Notice>{errorMessage(tree.error ?? timeline.error)}</Notice>
          </>
        }
      >
        <Show
          when={both(tree(), timeline())}
          keyed
          fallback={
            <>
              <Waiting />
              <p class="dim">Loading…</p>
            </>
          }
        >
          {(loaded) => (
            <StreamWorkspace
              conversationId={props.scope.conversationId}
              tree={loaded.tree}
              timeline={loaded.timeline}
              place={props.place}
            />
          )}
        </Show>
      </Show>
    </div>
  )
}
