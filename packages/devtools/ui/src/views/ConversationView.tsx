/**
 * One screen per conversation, no tabs: the recorded event stream on the left,
 * and what the selected event holds on the right.
 *
 * The page's own header belongs to the workspace, because what sits in it —
 * the lenses over the stream — is the stream's. All this holds is the header
 * shown while there is no stream yet.
 *
 * This is also where the conversation is watched. New events are folded into
 * the timeline already on screen rather than replacing it, so the workspace
 * below keeps running and the reader keeps their place.
 */

import type { ConversationTimeline, ConversationTreeView } from '../../../dist/advanced.js'
import { createResource, onCleanup, Show } from 'solid-js'
import type { Scope } from '../api.js'
import { fetchConversationTimeline, fetchConversationTree, subscribeTimeline } from '../api.js'
import { CopyButton } from '../components/CopyButton.jsx'
import { errorMessage, Notice } from '../components/Notice.jsx'
import { compositeKey } from '../keys.js'
import { mergeTimeline } from '../merge.js'
import type { Place } from '../router.js'
import { noteConversationChanged } from '../state.js'
import { StreamWorkspace } from './StreamWorkspace.jsx'

/** Both fetches, once both have landed — the workspace needs the pair. */
function both(
  tree: ConversationTreeView | undefined,
  timeline: ConversationTimeline | undefined,
): { readonly tree: ConversationTreeView; readonly timeline: ConversationTimeline } | undefined {
  if (tree === undefined || timeline === undefined) return undefined
  return { tree, timeline }
}

/**
 * Which conversation this is, as one string. The scope arrives as a fresh
 * object on every render, so keying anything on the object itself would refetch
 * and remount constantly.
 */
function scopeKey(scope: Scope): string {
  return compositeKey(scope.tenant ?? '', scope.conversationId)
}

export function ConversationView(props: {
  readonly scope: Scope
  /** Where in the stream the URL says to open, if it says anything. */
  readonly place: Place | undefined
}) {
  const key = (): string => scopeKey(props.scope)

  const [tree, treeResource] = createResource(key, () => fetchConversationTree(props.scope))
  const [timeline, timelineResource] = createResource(key, () =>
    fetchConversationTimeline(props.scope),
  )

  // Watching starts as soon as there is something to watch and stops with the
  // screen. Each answer is folded in, so an event already on screen keeps the
  // object it had and nothing holding it is torn down.
  // A look that finds nothing is left to say nothing at all: `mergeTimeline`
  // hands back the very timeline it was given, the signal sees no change, and
  // nothing re-renders. A look that fails is ignored — the next one will say
  // what this one could not, and an error notice over a hiccup would take a
  // working screen away.
  const watch = subscribeTimeline(props.scope, {
    onTimeline: (fresh) => {
      let grew = false
      timelineResource.mutate((held) => {
        if (held === undefined) return fresh
        const merged = mergeTimeline(held, fresh)
        grew = merged !== held
        return merged
      })
      // The tree grows with it: a new message is a new node, and the stream
      // cannot place an event whose message it has never heard of.
      if (grew) {
        void treeResource.refetch()
        // The sidebar's row for this conversation is now out of date, and a
        // conversation that just got its first message has no row at all.
        noteConversationChanged()
      }
    },
  })
  onCleanup(() => watch.close())

  /** Says which conversation this is while there is nothing else to say. */
  const Waiting = () => (
    <header class="page-header">
      <div class="page-title">
        <h1 class="mono">{props.scope.conversationId}</h1>
        <CopyButton text={props.scope.conversationId} label="Copy conversation id" />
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
        {/* Unkeyed on purpose: the workspace holds the cursor, the lit lenses
            and the pinned rail tab, and it has to outlive an arriving event.
            Moving to a different conversation is what resets it, and that is
            handled a level up, where the route is keyed. */}
        <Show
          when={both(tree(), timeline())}
          fallback={
            <>
              <Waiting />
              <p class="dim">Loading…</p>
            </>
          }
        >
          {(loaded) => (
            <StreamWorkspace
              scope={props.scope}
              conversationId={props.scope.conversationId}
              tree={loaded().tree}
              timeline={loaded().timeline}
              place={props.place}
            />
          )}
        </Show>
      </Show>
    </div>
  )
}
