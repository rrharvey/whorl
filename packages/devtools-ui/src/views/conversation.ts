import type { ConversationNodeView } from '@rharvey/whorl-devtools'
import {
  fetchConversationCost,
  fetchConversationRuns,
  fetchConversationTree,
  type Scope,
} from '../api.js'
import { el, mount } from '../dom.js'
import { formatTimestamp } from '../format.js'
import { routeHref } from '../router.js'
import { renderCostTable } from './cost.js'

function depthOf(nodeId: string, byId: ReadonlyMap<string, ConversationNodeView>): number {
  let depth = 0
  let current = byId.get(nodeId)
  while (current?.parentNodeId !== undefined) {
    depth += 1
    current = byId.get(current.parentNodeId)
  }
  return depth
}

function renderTree(root: Element, tree: Awaited<ReturnType<typeof fetchConversationTree>>): void {
  const byId = new Map(tree.nodes.map((node) => [node.nodeId, node]))
  const section = el(
    'section',
    {},
    el('h2', {}, 'Conversation tree'),
    el('p', {}, `head: ${tree.head ?? '—'}${tree.deleted ? ' · deleted' : ''}`),
  )
  if (tree.branches.length > 0) {
    section.append(
      el(
        'ul',
        {},
        ...tree.branches.map((branch) => el('li', {}, `${branch.fromNodeId}: ${branch.reason}`)),
      ),
    )
  }
  const rows = tree.nodes.map((node) => {
    const indent = '  '.repeat(depthOf(node.nodeId, byId))
    const text = node.parts
      .map((part) => (part.kind === 'inline' ? part.text : `[${part.kind}: ${part.mediaType}]`))
      .join(' ')
    return el(
      'tr',
      { class: node.onPath ? 'on-path' : '' },
      el('td', {}, `${indent}${node.role}`),
      el('td', {}, text),
      el('td', {}, node.interrupted ? 'interrupted' : ''),
    )
  })
  section.append(el('table', {}, el('tbody', {}, ...rows)))
  root.append(section)
}

async function renderRunList(root: Element, scope: Scope): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Runs'))
  root.append(section)
  const { runs } = await fetchConversationRuns(scope)
  const rows = runs.map((run) =>
    el(
      'tr',
      {},
      el(
        'td',
        {},
        el(
          'a',
          {
            href: routeHref({
              view: 'run',
              conversationId: scope.conversationId,
              runId: run.runId,
            }),
          },
          run.runId,
        ),
      ),
      el('td', {}, run.outcome),
      el('td', {}, run.parentRunId ?? '—'),
      el('td', {}, formatTimestamp(run.startedAt)),
      el('td', {}, formatTimestamp(run.endedAt)),
    ),
  )
  section.append(
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'run'),
          el('th', {}, 'outcome'),
          el('th', {}, 'parent'),
          el('th', {}, 'started'),
          el('th', {}, 'ended'),
        ),
      ),
      el('tbody', {}, ...rows),
    ),
  )
}

async function renderConversationCost(root: Element, scope: Scope): Promise<void> {
  const section = el('section', {}, el('h2', {}, 'Cost'))
  root.append(section)
  const report = await fetchConversationCost(scope)
  section.append(renderCostTable(report))
}

export async function renderConversation(root: Element, scope: Scope): Promise<void> {
  mount(
    root,
    el('h1', {}, `Conversation ${scope.conversationId}`),
    el(
      'p',
      {},
      el(
        'a',
        { href: routeHref({ view: 'health', conversationId: scope.conversationId }) },
        'Health',
      ),
    ),
  )
  const tree = await fetchConversationTree(scope)
  renderTree(root, tree)
  await renderRunList(root, scope)
  await renderConversationCost(root, scope)
}
