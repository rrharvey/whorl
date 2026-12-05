/**
 * The side panel for the whole conversation: what it cost and how long it
 * took, run by run, and where the money went by model, by tool and by kind of
 * host record.
 *
 * The server adds the conversation up and sends it with the timeline, so the
 * panel makes no request of its own. It has a row for each run that no other
 * run started. A run that another run started, such as a compaction, is inside
 * its parent's row. That way each run's cost is counted once.
 *
 * A row opens its run in the panel. The panel ends with the `whorl` command
 * that prints the same report as JSON. Everything here is log content and
 * reaches the DOM as text nodes only.
 */

import type { ConversationReport } from '@rrharvey/whorl-devtools'
import { For, Show } from 'solid-js'
import type { Thing } from '../chat.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { formatExactMs, formatInt, formatRollup, formatTokens } from '../format.js'
import { costGaps } from '../run-report.js'
import { CliFoot, PanelHead, Strip, type PanelFrame, type StripCell } from './pieces.jsx'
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
  readonly frame: PanelFrame
  readonly onInspect: (thing: Thing) => void
}) {
  const currency = () => props.report.cost.total?.currency
  const strip = (): readonly StripCell[] => {
    const report = props.report
    const cells: StripCell[] = [
      {
        label: 'runs',
        value: String(report.runs.length),
        hint: 'Runs no other run started. A run another run started is inside its row.',
      },
    ]
    const spent = formatRollup(report.cost)
    if (spent !== undefined) {
      const gaps = costGaps(report.cost)
      cells.push({
        label: 'cost',
        value: spent,
        hint:
          gaps.length === 0
            ? "Every run, the host's records and every run beneath, priced by the server's price sheet."
            : `A floor, not the bill. Left out: ${gaps.join(', ')}.`,
        bad: !report.cost.complete,
      })
    }
    cells.push(
      {
        label: 'wall',
        value: formatExactMs(report.wallMs),
        hint: "The conversation's first event to its last, the time between runs included.",
      },
      {
        label: 'in runs',
        value: formatExactMs(report.runMs),
        hint: "Each run's first event to its last, added up.",
      },
    )
    if (report.activeMs !== report.runMs) {
      cells.push({
        label: 'active',
        value: formatExactMs(report.activeMs),
        hint: 'The time in runs less the waits on a client-side tool.',
      })
    }
    return cells
  }

  return (
    <>
      <PanelHead
        kind="conversation"
        title="the whole conversation"
        hint={props.conversationId}
        frame={props.frame}
      />
      <Strip cells={strip()} />
      <Show when={props.report.runs.length > 0}>
        <Section title="runs">
          <table class="ptable" aria-label="Each run's cost and time">
            <thead>
              <tr>
                <th>run</th>
                <th>outcome</th>
                <th class="num" title="The run and every run beneath it.">
                  cost
                </th>
                <th class="num" title="The run's first event to its last.">
                  elapsed
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={props.report.runs}>
                {(row) => (
                  <tr
                    class="ptable-pick"
                    title={String(row.runId)}
                    onClick={() => props.onInspect({ kind: 'run', runId: String(row.runId) })}
                  >
                    <td class="mono">run {row.sequence}</td>
                    <td>
                      <Badge kind={outcomeKind(row.outcome)}>{row.outcome}</Badge>
                    </td>
                    <td
                      class="num mono"
                      classList={{ 'cost-floor': !row.cost.complete }}
                      title={
                        costGaps(row.cost).length === 0
                          ? undefined
                          : `A floor. Left out: ${costGaps(row.cost).join(', ')}`
                      }
                    >
                      {formatRollup(row.cost) ?? '—'}
                    </td>
                    <td class="num mono">{formatExactMs(row.elapsedMs)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Section>
      </Show>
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
                        <span class="dim" title="Calls the host recorded from inside its tools.">
                          {' '}
                          · host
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
                <th class="num" title="The host's records under these calls.">
                  records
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
                  A tool call's cost holds its host records and any run it started. That run's own
                  tool calls have rows here too, so these amounts can add up to more than the total.
                </td>
              </tr>
            </tfoot>
          </table>
        </Section>
      </Show>
      <Show when={props.report.breakdown.byHostRecordKind.length > 0}>
        <Section title="by kind of host record">
          <table class="ptable" aria-label="Cost and time by kind of host record">
            <thead>
              <tr>
                <th>kind</th>
                <th class="num">records</th>
                <th class="num" title="Each record's start to its end, added up.">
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
                          ? `${row.unpriced} of these records had no price on the sheet`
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
