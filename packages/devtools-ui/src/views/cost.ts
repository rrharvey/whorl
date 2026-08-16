import type { CostReport } from '@rharvey/whorl-devtools'
import { el } from '../dom.js'
import { formatCost, formatTokens } from '../format.js'

export function renderCostTable(report: CostReport): HTMLElement {
  const { totals } = report
  return el(
    'table',
    {},
    el(
      'tbody',
      {},
      el('tr', {}, el('th', {}, 'Model calls'), el('td', {}, String(totals.modelCalls))),
      el('tr', {}, el('th', {}, 'Tool calls'), el('td', {}, String(totals.toolCalls))),
      el('tr', {}, el('th', {}, 'Runs'), el('td', {}, String(totals.runs))),
      el('tr', {}, el('th', {}, 'Input tokens'), el('td', {}, formatTokens(totals.inputTokens))),
      el('tr', {}, el('th', {}, 'Output tokens'), el('td', {}, formatTokens(totals.outputTokens))),
      el(
        'tr',
        {},
        el('th', {}, 'Cache read tokens'),
        el('td', {}, formatTokens(totals.cacheReadTokens)),
      ),
      el(
        'tr',
        {},
        el('th', {}, 'Cache write tokens'),
        el('td', {}, formatTokens(totals.cacheWriteTokens)),
      ),
      el('tr', {}, el('th', {}, 'Cost'), el('td', {}, formatCost(totals.cost))),
      el('tr', {}, el('th', {}, 'Unpriced calls'), el('td', {}, String(totals.unpriced))),
    ),
  )
}
