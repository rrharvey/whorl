/**
 * One run as a table, read from its report: the work before each request,
 * each model call, reply check and tool call, the host's records under the
 * tool call that made them, and each run beneath under the place it ran. Each
 * row shows what it sent, got back, cost and took, and a bar on a time axis
 * the rows share.
 *
 * The same table is drawn in two places. In the chat it sits under a run's
 * line, where the column is narrow, so the cache columns and then the time
 * bars drop out as the room runs short. In the run panel it has the room for
 * every column. The stylesheet decides which by the width the table is given,
 * so nothing here knows where it is.
 *
 * The total row is the run's complete cost: its own model calls, the host's
 * records and every run beneath. A total that leaves something out ends in a
 * plus sign, and its hover says what was left out.
 *
 * A row opens its call, its run or its record in the side panel. Everything
 * here is log content and reaches the DOM as text nodes only.
 */

import { For, Show } from 'solid-js'
import { sameThing, type Thing } from '../chat.js'
import { formatCallCost, formatExactMs, formatInt } from '../format.js'
import { costGaps } from '../run-report.js'
import { spanOn, type RowCost, type RunTrace, type TraceBatch, type TraceRow } from '../trace.js'

/** A token cell: the count in full, or a dash when the row holds none. */
function tokens(count: number | undefined): string {
  return count === undefined ? '—' : formatInt(count)
}

/** Rows that never carry tokens leave the token cells empty, so a dash means "none recorded". */
function hasTokens(row: TraceRow): boolean {
  return (
    row.kind === 'model' || row.kind === 'record' || row.kind === 'run' || row.kind === 'cancelled'
  )
}

/**
 * A row's cost: six decimal places, or why there is no figure. `currency` is
 * the total's, so an amount in another currency names its own.
 */
function costCell(cost: RowCost | undefined, currency: string | undefined): string {
  if (cost === undefined) return ''
  if (cost.kind === 'figure') {
    if (cost.figure.state === 'priced') return cost.figure.amount.toFixed(6)
    return cost.figure.reason === 'no-usage' ? '—' : 'unpriced'
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') return host.figure.amount.toFixed(6)
    if (host.basis === 'stated') {
      return host.currency === currency
        ? host.amount.toFixed(6)
        : `${host.amount.toFixed(6)} ${host.currency}`
    }
    return host.basis === 'unpriced' ? 'unpriced' : '—'
  }
  const rollup = cost.cost
  if (rollup.total === undefined) return rollup.complete ? '' : 'unpriced'
  return `${rollup.total.amount.toFixed(6)}${rollup.complete ? '' : ' +'}`
}

function costHint(cost: RowCost | undefined): string | undefined {
  if (cost === undefined) return undefined
  if (cost.kind === 'figure') {
    const figure = cost.figure
    return figure.state === 'priced'
      ? `${formatCallCost(figure.amount, figure.currency)} under price sheet ${figure.priceSheetVersion}`
      : `No price: ${figure.reason}`
  }
  if (cost.kind === 'host') {
    const host = cost.cost
    if (host.basis === 'priced') {
      return `Priced by price sheet ${host.figure.priceSheetVersion} from what the host recorded`
    }
    if (host.basis === 'stated') {
      return host.unpriced === undefined
        ? 'The amount the host stated'
        : `The amount the host stated. The price sheet could not price it: ${host.unpriced.reason}`
    }
    if (host.basis === 'unpriced') return `No price: ${host.figure.reason}`
    return 'The host recorded nothing to price'
  }
  const gaps = costGaps(cost.cost)
  return gaps.length === 0
    ? 'Everything under this row, added up'
    : `Everything under this row, added up. Left out: ${gaps.join(', ')}`
}

/** What a row is called in the hover of its time bar. */
function barHint(row: TraceRow, trace: RunTrace): string {
  const from = row.startTs - trace.startTs
  const to = row.endTs === undefined ? undefined : row.endTs - trace.startTs
  const span =
    to === undefined
      ? `${formatInt(from)} ms, still open`
      : `${formatInt(from)}–${formatInt(to)} ms`
  const parts = [`${span} into the run`]
  if (row.retryWaitMs !== undefined && row.retryWaitMs > 0) {
    parts.push(`${formatInt(row.retryWaitMs)} ms of it planned as waits between retries`)
  }
  if (row.outsideMs !== undefined && row.outsideMs > 0) {
    parts.push(`${formatInt(row.outsideMs)} ms in the host's outside calls`)
  }
  return parts.join(', ')
}

/** What the batch chip says on hover. */
export function batchHint(batch: TraceBatch): string {
  const cap =
    batch.concurrency < batch.size
      ? ` At most ${batch.concurrency} ran at once, so a call waited for a place.`
      : ''
  return `These ${batch.size} calls ran at the same time, because each tool sets concurrent. Their results reached the conversation in the order the model asked.${cap}`
}

function totalCost(trace: RunTrace): string {
  const cost = trace.cost
  if (cost.total === undefined) return cost.complete ? '—' : 'unpriced'
  return `${cost.total.amount.toFixed(6)}${cost.complete ? '' : ' +'}`
}

export function RunTraceTable(props: {
  readonly trace: RunTrace
  /** What the side panel has open, so its row is marked. */
  readonly selected: Thing | undefined
  readonly onInspect: (thing: Thing) => void
  /** Open a host record in the side panel. */
  readonly onOpenRecord?: (id: string) => void
}) {
  const axis = () => ({ startTs: props.trace.startTs, endTs: props.trace.endTs })
  const elapsed = () => props.trace.endTs - props.trace.startTs
  const currency = () => props.trace.cost.total?.currency
  const open = (row: TraceRow): void => {
    if (row.thing !== undefined) props.onInspect(row.thing)
    else if (row.recordId !== undefined) props.onOpenRecord?.(row.recordId)
  }
  return (
    <div class="trace" role="table" aria-label="Everything this run did">
      <div class="trace-head" role="row">
        <span role="columnheader" class="trace-n">
          #
        </span>
        <span role="columnheader" class="trace-name">
          call
        </span>
        <span role="columnheader" class="trace-outcome">
          outcome
        </span>
        <span role="columnheader" class="trace-num" title="usage.normalized.inputTokens">
          in
        </span>
        <span
          role="columnheader"
          class="trace-num trace-cache"
          title="usage.normalized.cacheReadTokens"
        >
          cache rd
        </span>
        <span
          role="columnheader"
          class="trace-num trace-cache"
          title="usage.normalized.cacheWriteTokens"
        >
          cache wr
        </span>
        <span role="columnheader" class="trace-num" title="usage.normalized.outputTokens">
          out
        </span>
        <span
          role="columnheader"
          class="trace-num trace-cost"
          title="A tool call or a run beneath shows everything under it, added up."
        >
          cost
        </span>
        <span
          role="columnheader"
          class="trace-num"
          title="A model call: request sent to response recorded. A tool call: durationMs. A host record: its start to its end."
        >
          took
        </span>
        <span role="columnheader" class="trace-lane trace-axis">
          <span>0</span>
          <span>{formatExactMs(elapsed())}</span>
        </span>
      </div>
      <For each={props.trace.rows}>
        {(row, at) => {
          const span = () => spanOn(axis(), row.startTs, row.endTs ?? props.trace.endTs)
          return (
            <button
              type="button"
              role="row"
              class="trace-row"
              classList={{
                // The rows around a request open the same call as the model row. Only
                // the model row is marked, so one open call lights one row.
                selected:
                  row.kind !== 'before' &&
                  row.kind !== 'guardrail' &&
                  row.thing !== undefined &&
                  sameThing(props.selected, row.thing),
                bad: row.bad,
                tool: row.kind === 'tool',
                quiet: row.kind === 'before' || row.kind === 'guardrail',
                batched: row.batch !== undefined,
                'batch-first': row.batch?.index === 0,
                'batch-last': row.batch !== undefined && row.batch.index === row.batch.size - 1,
              }}
              data-kind={row.kind}
              data-depth={row.depth}
              onClick={() => open(row)}
            >
              <span role="cell" class="trace-n">
                {at() + 1}
              </span>
              <span
                role="cell"
                class="trace-name mono"
                style={{ 'padding-left': `${row.depth * 14 + (row.kind === 'tool' ? 12 : 0)}px` }}
              >
                {row.name}
                <Show when={row.kind === 'model' && row.stepIndex !== undefined}>
                  <span class="dim"> · step {row.stepIndex}</span>
                </Show>
                <Show when={row.batch}>
                  {(batch) => (
                    <Show when={batch().index === 0}>
                      <span class="trace-batch" title={batchHint(batch())}>
                        {batch().size} together
                      </span>
                    </Show>
                  )}
                </Show>
                <Show when={row.overlapsSubRun === true}>
                  <span
                    class="trace-retries"
                    title="This record carries a cost, and a run beneath ran inside it. Whorl already counts that run, so the same work may be counted twice."
                  >
                    overlaps a run
                  </span>
                </Show>
              </span>
              <span role="cell" class="trace-outcome">
                <span class="trace-word" classList={{ bad: row.bad, open: row.outcome === 'open' }}>
                  {row.outcome}
                </span>
                <Show when={row.retries > 0}>
                  <span class="trace-retries" title="model.request.retried events in this call">
                    {row.retries} {row.retries === 1 ? 'retry' : 'retries'}
                  </span>
                </Show>
              </span>
              <span role="cell" class="trace-num">
                {hasTokens(row) ? tokens(row.inputTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cache">
                {hasTokens(row) ? tokens(row.cacheReadTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cache">
                {hasTokens(row) ? tokens(row.cacheWriteTokens) : ''}
              </span>
              <span role="cell" class="trace-num">
                {hasTokens(row) ? tokens(row.outputTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cost" title={costHint(row.cost)}>
                {costCell(row.cost, currency())}
              </span>
              <span role="cell" class="trace-num">
                {row.tookMs === undefined ? '—' : formatInt(row.tookMs)}
              </span>
              <span role="cell" class="trace-lane" title={barHint(row, props.trace)}>
                <span
                  class="trace-bar"
                  classList={{ open: row.endTs === undefined }}
                  style={{ left: `${span().left}%`, width: `${span().width}%` }}
                />
              </span>
            </button>
          )
        }}
      </For>
      <div class="trace-total" role="row">
        <span role="cell" class="trace-n" />
        <span role="cell" class="trace-name">
          total
        </span>
        <span role="cell" class="trace-outcome" />
        <span role="cell" class="trace-num">
          {formatInt(props.trace.tokens.inputTokens)}
        </span>
        <span role="cell" class="trace-num trace-cache">
          {formatInt(props.trace.tokens.cacheReadTokens)}
        </span>
        <span role="cell" class="trace-num trace-cache">
          {formatInt(props.trace.tokens.cacheWriteTokens)}
        </span>
        <span role="cell" class="trace-num">
          {formatInt(props.trace.tokens.outputTokens)}
        </span>
        <span
          role="cell"
          class="trace-num trace-cost"
          title={
            costGaps(props.trace.cost).length === 0
              ? 'The whole run: its model calls, the host records and every run beneath.'
              : `A floor, not the bill. Left out: ${costGaps(props.trace.cost).join(', ')}`
          }
        >
          {totalCost(props.trace)}
        </span>
        <span role="cell" class="trace-num">
          {formatInt(elapsed())}
        </span>
        <span
          role="cell"
          class="trace-lane trace-unit"
          title="The cost column is in the price sheet's currency. The took column is in milliseconds."
        >
          {currency() === undefined ? 'ms' : `${currency()} · ms`}
        </span>
      </div>
    </div>
  )
}
