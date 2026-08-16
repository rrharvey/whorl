import type { CostReport } from '@rharvey/whorl-devtools'
import { For } from 'solid-js'
import { formatCost, formatTokens } from '../format.js'

export function CostTable(props: { readonly report: CostReport }) {
  const rows = () => {
    const { totals } = props.report
    return [
      ['Model calls', String(totals.modelCalls)],
      ['Tool calls', String(totals.toolCalls)],
      ['Runs', String(totals.runs)],
      ['Input tokens', formatTokens(totals.inputTokens)],
      ['Output tokens', formatTokens(totals.outputTokens)],
      ['Cache read tokens', formatTokens(totals.cacheReadTokens)],
      ['Cache write tokens', formatTokens(totals.cacheWriteTokens)],
      ['Cost', formatCost(totals.cost)],
      ['Unpriced calls', String(totals.unpriced)],
    ] as const
  }
  return (
    <table class="kv-table">
      <tbody>
        <For each={rows()}>
          {([label, value]) => (
            <tr>
              <th>{label}</th>
              <td>{value}</td>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  )
}
