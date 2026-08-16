import type { ConversationNodeView, ConversationTreeView } from '@rharvey/whorl-devtools'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { Badge } from '../components/Badge.jsx'
import { ContentParts, partPreview } from '../components/ContentParts.jsx'
import { Notice } from '../components/Notice.jsx'
import { orderTree } from '../tree.js'

function defaultSelection(tree: ConversationTreeView): string | undefined {
  // The deepest on-path node is where the conversation currently stands —
  // the most useful thing to open with.
  for (let i = tree.nodes.length - 1; i >= 0; i -= 1) {
    const node = tree.nodes[i]
    if (node !== undefined && node.onPath) return node.nodeId
  }
  return tree.nodes[0]?.nodeId
}

function NodeDetail(props: { readonly node: ConversationNodeView }) {
  return (
    <div class="node-detail">
      <div class="detail-head">
        <span class="micro-label">{props.node.role}</span>
        <Show when={props.node.onPath}>
          <Badge kind="ok">on path</Badge>
        </Show>
        <Show when={props.node.interrupted}>
          <Badge kind="error">interrupted</Badge>
        </Show>
      </div>
      <table class="kv-table">
        <tbody>
          <tr>
            <th>Node</th>
            <td class="mono">{props.node.nodeId}</td>
          </tr>
          <tr>
            <th>Parent</th>
            <td class="mono">{props.node.parentNodeId ?? '—'}</td>
          </tr>
        </tbody>
      </table>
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
  const selected = () => props.tree.nodes.find((node) => node.nodeId === selectedId())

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
          <Show when={selected()} keyed fallback={<Notice>Select a node.</Notice>}>
            {(node) => <NodeDetail node={node} />}
          </Show>
        </div>
      </div>
    </Show>
  )
}
