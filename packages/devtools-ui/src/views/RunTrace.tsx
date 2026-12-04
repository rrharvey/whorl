/**
 * One run as a table of its model calls and tool calls, each with what it
 * sent, got back, cost and took, and a bar on a time axis the rows share.
 *
 * The same table is drawn in two places. In the chat it sits under a run's
 * line, where the column is narrow, so the cache columns and then the time
 * bars drop out as the room runs short. In the run panel it has the room for
 * every column. The stylesheet decides which by the width the table is given,
 * so nothing here knows where it is.
 *
 * A row opens its call in the side panel. Everything here is log content and
 * reaches the DOM as text nodes only.
 */

import { For, Show } from 'solid-js'
import { sameThing, type Thing } from '../chat.js'
import { formatCallCost, formatExactMs, formatInt } from '../format.js'
import { spanOn, type RunTrace, type TraceRow } from '../trace.js'

/** A token cell: the count in full, or a dash when the record holds none. */
function tokens(count: number | undefined): string {
  return count === undefined ? '—' : formatInt(count)
}

/** A row's cost: six decimal places, or why there is no figure. */
function costCell(row: TraceRow): string {
  if (row.kind === 'tool') return ''
  if (row.cost === undefined) return '—'
  if (row.cost.state === 'priced') return row.cost.amount.toFixed(6)
  return row.cost.reason === 'no-usage' ? '—' : 'unpriced'
}

function costHint(row: TraceRow): string | undefined {
  if (row.cost === undefined) return undefined
  if (row.cost.state === 'priced') {
    return `${formatCallCost(row.cost.amount, row.cost.currency)} under price sheet ${row.cost.priceSheetVersion}`
  }
  return `No price: ${row.cost.reason}`
}

/** What a row is called in the hover of its time bar. */
function barHint(row: TraceRow, trace: RunTrace): string {
  const from = row.startTs - trace.startTs
  const to = row.endTs === undefined ? undefined : row.endTs - trace.startTs
  const span =
    to === undefined
      ? `${formatInt(from)} ms, still open`
      : `${formatInt(from)}–${formatInt(to)} ms`
  const waits = row.waits.reduce((sum, wait) => sum + (wait.endTs - wait.startTs), 0)
  return waits > 0
    ? `${span} into the run, ${formatInt(waits)} ms of it waiting to retry`
    : `${span} into the run`
}

export function RunTraceTable(props: {
  readonly trace: RunTrace
  /** What the side panel has open, so its row is marked. */
  readonly selected: Thing | undefined
  readonly onInspect: (thing: Thing) => void
}) {
  const axis = () => ({ startTs: props.trace.startTs, endTs: props.trace.endTs })
  const elapsed = () => props.trace.endTs - props.trace.startTs
  return (
    <div class="trace" role="table" aria-label="Model calls and tool calls of this run">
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
        <span role="columnheader" class="trace-num trace-cost">
          cost
        </span>
        <span
          role="columnheader"
          class="trace-num"
          title="A model call: request sent to response recorded. A tool call: durationMs."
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
                selected: sameThing(props.selected, row.thing),
                bad: row.bad,
                tool: row.kind === 'tool',
              }}
              data-kind={row.kind}
              onClick={() => props.onInspect(row.thing)}
            >
              <span role="cell" class="trace-n">
                {at() + 1}
              </span>
              <span role="cell" class="trace-name mono">
                {row.name}
                <Show when={row.kind === 'model' && row.stepIndex !== undefined}>
                  <span class="dim"> · step {row.stepIndex}</span>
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
                {row.kind === 'model' ? tokens(row.inputTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cache">
                {row.kind === 'model' ? tokens(row.cacheReadTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cache">
                {row.kind === 'model' ? tokens(row.cacheWriteTokens) : ''}
              </span>
              <span role="cell" class="trace-num">
                {row.kind === 'model' ? tokens(row.outputTokens) : ''}
              </span>
              <span role="cell" class="trace-num trace-cost" title={costHint(row)}>
                {costCell(row)}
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
                <For each={row.waits}>
                  {(wait) => {
                    const waited = () => spanOn(axis(), wait.startTs, wait.endTs)
                    return (
                      <span
                        class="trace-wait"
                        style={{ left: `${waited().left}%`, width: `${waited().width}%` }}
                      />
                    )
                  }}
                </For>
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
          {formatInt(props.trace.totals.inputTokens)}
        </span>
        <span role="cell" class="trace-num trace-cache">
          {formatInt(props.trace.totals.cacheReadTokens)}
        </span>
        <span role="cell" class="trace-num trace-cache">
          {formatInt(props.trace.totals.cacheWriteTokens)}
        </span>
        <span role="cell" class="trace-num">
          {formatInt(props.trace.totals.outputTokens)}
        </span>
        <span
          role="cell"
          class="trace-num trace-cost"
          title={
            props.trace.totals.unpriced > 0
              ? `${props.trace.totals.unpriced} model calls have no price and are left out`
              : undefined
          }
        >
          {props.trace.totals.cost === undefined
            ? props.trace.totals.unpriced > 0
              ? 'unpriced'
              : '—'
            : `${props.trace.totals.cost.amount.toFixed(6)}${props.trace.totals.unpriced > 0 ? ' +' : ''}`}
        </span>
        <span role="cell" class="trace-num">
          {formatInt(elapsed())}
        </span>
        <span
          role="cell"
          class="trace-lane trace-unit"
          title="The cost column is in the price sheet's currency. The took column is in milliseconds."
        >
          {props.trace.totals.cost === undefined
            ? 'ms'
            : `${props.trace.totals.cost.currency} · ms`}
        </span>
      </div>
    </div>
  )
}
