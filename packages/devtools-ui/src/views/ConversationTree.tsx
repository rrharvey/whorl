import type { ConversationNodeView, ConversationTreeView } from '@rharvey/whorl-devtools'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { Badge } from '../components/Badge.jsx'
import { ContentParts, partPreview } from '../components/ContentParts.jsx'
import { Notice } from '../components/Notice.jsx'
import { ancestorPath, orderTree } from '../tree.js'

function defaultSelection(tree: ConversationTreeView): string | undefined {
  // The deepest on-path node is where the conversation currently stands —
  // the most useful thing to open with.
  for (let i = tree.nodes.length - 1; i >= 0; i -= 1) {
    const node = tree.nodes[i]
    if (node !== undefined && node.onPath) return node.nodeId
  }
  return tree.nodes[0]?.nodeId
}

function TranscriptMessage(props: {
  readonly node: ConversationNodeView
  readonly selected: boolean
}) {
  return (
    <div class="transcript-msg" classList={{ selected: props.selected }}>
      <div class="detail-head">
        <span class="micro-label">{props.node.role}</span>
        <Show when={props.node.interrupted}>
          <Badge kind="error">interrupted</Badge>
        </Show>
        <span class="dim mono transcript-node-id">{props.node.nodeId}</span>
      </div>
      <ContentParts parts={props.node.parts} />
    </div>
  )
}

export function ConversationTree(props: { readonly tree: ConversationTreeView }) {
  const ordered = createMemo(() => orderTree(props.tree.nodes))
  const branchesFrom = createMemo(() => {
    const byNode = new Map<string, string[]>()
    for (const branch of props.tree.branches) {
      const reasons = byNode.get(branch.fromNodeId)
      if (reasons === undefined) byNode.set(branch.fromNodeId, [branch.reason])
      else reasons.push(branch.reason)
    }
    return byNode
  })
  const [selectedId, setSelectedId] = createSignal(defaultSelection(props.tree))
  // The whole point of selecting a node is to see what it would actually
  // have as context — so the detail pane shows the full chain from the
  // root down to it, not just that one message.
  const path = createMemo(() =>
    selectedId() === undefined ? [] : ancestorPath(props.tree.nodes, selectedId() ?? ''),
  )

  return (
    <Show when={props.tree.nodes.length > 0} fallback={<Notice>No messages yet.</Notice>}>
      <div class="master-detail">
        <div class="master-list" role="listbox" aria-label="conversation nodes">
          <For each={ordered()}>
            {({ node, depth }) => (
              <button
                type="button"
                class="node-row"
                classList={{
                  selected: node.nodeId === selectedId(),
                  'on-path': node.onPath,
                }}
                role="option"
                aria-selected={node.nodeId === selectedId()}
                style={{ 'padding-left': `${12 + depth * 14}px` }}
                onClick={() => setSelectedId(node.nodeId)}
              >
                <span class="node-role micro-label">{node.role}</span>
                <span class="node-preview">{partPreview(node.parts)}</span>
                <Show when={node.interrupted}>
                  <Badge kind="error">int</Badge>
                </Show>
                <Show when={branchesFrom().has(node.nodeId)}>
                  <span class="node-branch" title={branchesFrom().get(node.nodeId)?.join(', ')}>
                    ⑂ {branchesFrom().get(node.nodeId)?.join(', ')}
                  </span>
                </Show>
              </button>
            )}
          </For>
        </div>
        <div class="detail-pane">
          <Show when={path().length > 0} fallback={<Notice>Select a node.</Notice>}>
            <p class="dim transcript-hint">
              Context as of the selected message — {path().length} message
              {path().length === 1 ? '' : 's'} from the root.
            </p>
            <For each={path()}>
              {(node) => <TranscriptMessage node={node} selected={node.nodeId === selectedId()} />}
            </For>
          </Show>
        </div>
      </div>
    </Show>
  )
}
