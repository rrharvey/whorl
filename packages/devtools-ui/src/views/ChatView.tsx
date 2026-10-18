/**
 * The path being followed, read as a plain transcript — who said what, in
 * order, with tool turns called out rather than hidden.
 *
 * A lens, not a page: it reads the same path `EventStream` draws and adds
 * nothing to the record. Flip to it to read a conversation quickly; flip
 * back to `EventStream` to see what a transcript leaves out — the runs, the
 * timings, the forks not taken.
 */

import type { ConversationNodeView } from '@rrharvey/whorl-devtools'
import { For, Show } from 'solid-js'
import { ContentParts } from '../components/ContentParts.jsx'
import type { StreamNode } from '../stream.js'

const ROLE_LABEL: Record<string, string> = {
  user: 'you',
  assistant: 'assistant',
  system: 'system',
  tool: 'tool',
}

export function ChatView(props: {
  /** Root first, the same order `buildStream` walks the path in. */
  readonly path: readonly StreamNode[]
  readonly nodeById: ReadonlyMap<string, ConversationNodeView>
}) {
  return (
    <div class="chat-view">
      <Show
        when={props.path.length > 0}
        fallback={<p class="dim chat-empty">Nothing said yet — send the first message below.</p>}
      >
        <For each={props.path}>
          {(node) => {
            const full = () => props.nodeById.get(node.nodeId)
            return (
              <article class="chat-turn" classList={{ [`chat-turn-${node.role}`]: true }}>
                <header class="chat-turn-head">
                  <span class="chat-turn-role">{ROLE_LABEL[node.role] ?? node.role}</span>
                  <Show when={node.interrupted}>
                    <span class="chat-turn-interrupted">interrupted</span>
                  </Show>
                </header>
                <Show when={full()} keyed>
                  {(loaded) => <ContentParts parts={loaded.parts} />}
                </Show>
              </article>
            )
          }}
        </For>
      </Show>
    </div>
  )
}
