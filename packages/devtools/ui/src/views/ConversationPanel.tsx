/**
 * The conversation row of the inspector, opened: how long the conversation
 * took, and where its money went by model, by tool and by kind of outside
 * call.
 *
 * The runs sit in the outline right under this row, with their costs and
 * times, so nothing here lists them again. The server adds the conversation up
 * and sends it with the timeline, so the panel makes no request of its own.
 *
 * The body ends with the `whorl` command that prints the same report as JSON.
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { ConversationReport } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import { formatExactMs, formatInt, formatTokens } from '../format.js'
import { CliFoot, Strip, type StripCell } from './pieces.jsx'
import { CostSection, Section } from './RunSections.jsx'

type Breakdown = ConversationReport['breakdown']

/**
 * A breakdown row's cost. Six decimal places when it has an amount, with a
 * plus sign when some of its calls had no price. "unpriced" when none had one.
 */
function amountCell(amount: number | undefined, unpriced: number): string {
  if (amount === undefined) return unpriced > 0 ? 'unpriced' : '—'
  return `${amount.toFixed(6)}${unpriced > 0 ? ' +' : ''}`
}

/** The costliest rows first. Rows with no amount keep their order, after the rest. */
function byAmount<Row extends { readonly amount?: number }>(rows: readonly Row[]): readonly Row[] {
  return rows.toSorted((a, b) => (b.amount ?? -1) - (a.amount ?? -1))
}

function requestTokens(row: Breakdown['byModel'][number]): number {
  return row.usage.inputTokens + row.usage.cacheReadTokens + row.usage.cacheWriteTokens
}

export function ConversationPanel(props: {
  readonly conversationId: string
  readonly report: ConversationReport
}) {
  const currency = () => props.report.cost.total?.currency
  const strip = (): readonly StripCell[] => {
    const report = props.report
    const cells: StripCell[] = []
    cells.push(
      {
        label: 'first event to last',
        value: formatExactMs(report.wallMs),
        hint: "The conversation's first event to its last, the time between runs included.",
      },
      {
        label: 'time in runs',
        value: formatExactMs(report.runMs),
        hint: "Each run's first event to its last, added up.",
      },
    )
    if (report.activeMs !== report.runMs) {
      cells.push({
        label: 'less waiting for answers',
        value: formatExactMs(report.activeMs),
        hint: 'The time in runs less the waits on a client-side tool.',
      })
    }
    return cells
  }

  return (
    <>
      <Strip cells={strip()} />
      <CostSection
        cost={props.report.cost}
        hostRecordsState={props.report.hostRecords}
        priceSheet={props.report.priceSheet}
        of="conversation"
      />
      <Show when={props.report.breakdown.byModel.length > 0}>
        <Section title="by model">
          <table class="ptable" aria-label="Cost by model">
            <thead>
              <tr>
                <th>model</th>
                <th class="num">calls</th>
                <th class="num" title="inputTokens + cacheReadTokens + cacheWriteTokens">
                  in
                </th>
                <th class="num" title="outputTokens">
                  out
                </th>
                <th class="num">{currency() ?? 'cost'}</th>
              </tr>
            </thead>
            <tbody>
              <For each={byAmount(props.report.breakdown.byModel)}>
                {(row) => (
                  <tr>
                    <td class="mono">
                      {row.providerId}/{row.model}
                      <Show when={row.source === 'host-record'}>
                        <span class="dim" title="Calls your code made itself and recorded.">
                          {' '}
                          · outside call
                        </span>
                      </Show>
                    </td>
                    <td class="num mono">{formatInt(row.calls)}</td>
                    <td class="num mono">{formatTokens(requestTokens(row))}</td>
                    <td class="num mono">{formatTokens(row.usage.outputTokens)}</td>
                    <td
                      class="num mono"
                      title={
                        row.unpriced > 0
                          ? `${row.unpriced} of these calls had no price on the sheet`
                          : undefined
                      }
                    >
                      {amountCell(row.amount, row.unpriced)}
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Section>
      </Show>
      <Show when={props.report.breakdown.byTool.length > 0}>
        <Section title="by tool">
          <table class="ptable" aria-label="Cost and time by tool">
            <thead>
              <tr>
                <th>tool</th>
                <th class="num">calls</th>
                <th class="num" title="Calls that failed or answered with an error result.">
                  errors
                </th>
                <th class="num" title="Each call's duration, added up.">
                  ms
                </th>
                <th class="num" title="Outside calls recorded under these calls.">
                  outside calls
                </th>
                <th class="num">{currency() ?? 'cost'}</th>
              </tr>
            </thead>
            <tbody>
              <For each={byAmount(props.report.breakdown.byTool)}>
                {(row) => (
                  <tr>
                    <td class="mono">{row.name}</td>
                    <td class="num mono">{formatInt(row.calls)}</td>
                    <td class="num mono" classList={{ bad: row.errors > 0 }}>
                      {formatInt(row.errors)}
                    </td>
                    <td class="num mono">{formatInt(row.ms)}</td>
                    <td class="num mono">{formatInt(row.hostRecords)}</td>
                    <td class="num mono">{amountCell(row.amount, 0)}</td>
                  </tr>
                )}
              </For>
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={6}>
                  A tool call's cost holds its outside calls and any run it started. That run's own
                  tool calls have rows here too, so these amounts can add up to more than the total.
                </td>
              </tr>
            </tfoot>
          </table>
        </Section>
      </Show>
      <Show when={props.report.breakdown.byHostRecordKind.length > 0}>
        <Section title="by kind of outside call">
          <table class="ptable" aria-label="Cost and time by kind of outside call">
            <thead>
              <tr>
                <th>kind</th>
                <th class="num">calls</th>
                <th class="num" title="Each call's start to its end, added up.">
                  ms
                </th>
                <th class="num">{currency() ?? 'cost'}</th>
              </tr>
            </thead>
            <tbody>
              <For each={byAmount(props.report.breakdown.byHostRecordKind)}>
                {(row) => (
                  <tr>
                    <td class="mono">{row.kind}</td>
                    <td class="num mono">{formatInt(row.records)}</td>
                    <td class="num mono">{formatInt(row.ms)}</td>
                    <td
                      class="num mono"
                      title={
                        row.unpriced > 0
                          ? `${row.unpriced} of these calls had no price on the sheet`
                          : undefined
                      }
                    >
                      {amountCell(row.amount, row.unpriced)}
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Section>
      </Show>
      <CliFoot command={`whorl conversations report ${props.conversationId}`} />
    </>
  )
}
