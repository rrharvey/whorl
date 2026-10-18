/**
 * The rail when the cursor sits on a way forward at a split: what is down that
 * side of the conversation, and how to take it.
 *
 * Unlike the event views, nothing here is folded up to a point in time — a way
 * forward is a whole side of the tree, so every number counts all of it.
 */

import type { ConversationTreeView } from '@rrharvey/whorl-devtools'
import { createMemo, For, Show } from 'solid-js'
import { branchFacts } from '../branch.js'
import { ContentParts, partPreview } from '../components/ContentParts.jsx'
import type { BranchOption } from '../stream.js'

export function BranchDetail(props: {
  readonly atNodeId: string
  readonly option: BranchOption
  readonly options: readonly BranchOption[]
  readonly tree: ConversationTreeView
  readonly onChoose: (atNodeId: string, nodeId: string) => void
}) {
  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const which = createMemo(
    () => props.options.findIndex((option) => option.nodeId === props.option.nodeId) + 1,
  )
  const splitsAfter = createMemo(() => {
    const node = nodeById().get(props.atNodeId)
    return node === undefined ? props.atNodeId : `${node.role} · ${partPreview(node.parts)}`
  })
  const shows = createMemo(() => nodeById().get(props.option.showsNodeId))

  return (
    <section class="rail-section">
      <p class="detail-type mono">{props.option.reason ?? 'the original line'}</p>
      <p class="rail-hint mono">
        way {which()} of {props.options.length}
        <Show when={props.option.chosen}> · the one being followed</Show>
      </p>
      <p class="view-scope micro-label">everything recorded down this way, not folded to a point</p>

      <div class="fact">
        <span class="fact-label micro-label">splits after</span>
        <span class="fact-value">{splitsAfter()}</span>
      </div>
      <For each={branchFacts(props.option, nodeById().get(props.atNodeId)?.ts)}>
        {(fact) => (
          <div class="fact">
            <span class="fact-label micro-label">{fact.label}</span>
            <span class="fact-value">{fact.value}</span>
          </div>
        )}
      </For>

      <p class="block-head micro-label">how this way opens</p>
      <Show when={shows()} keyed fallback={<p class="rail-hint">Nothing was said down here.</p>}>
        {(node) => <ContentParts parts={node.parts} />}
      </Show>

      <Show
        when={!props.option.chosen}
        fallback={<p class="rail-hint">The stream below already follows this way.</p>}
      >
        <button
          type="button"
          class="follow-way"
          onClick={() => props.onChoose(props.atNodeId, props.option.nodeId)}
        >
          follow this way
        </button>
      </Show>
    </section>
  )
}
