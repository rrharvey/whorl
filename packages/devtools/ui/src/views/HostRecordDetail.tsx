/**
 * An outside call: work a tool's code did outside Whorl and recorded, such as
 * a paid search.
 *
 * Whorl did not make the call and kept no events of it. So the first line says
 * where the record came from, and what follows is the record as that code
 * wrote it: what it cost and how that was worked out, when it ran, the facts
 * it chose to keep, and the payload.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord, TimelineRun } from '../../../dist/index.js'
import type { TimelineEvent } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime } from '../event-detail.js'
import { formatCallCost, formatExactMs, formatInt } from '../format.js'
import { tookMs } from '../host-rows.js'
import type { HostCost } from '../trace.js'
import { Fact } from './RunSections.jsx'
import { hostCostWords } from './trace-cells.js'

/** The amount behind a record's cost, in full, when there is one. */
function amountOf(cost: HostCost): string | undefined {
  if (cost.basis === 'priced') return formatCallCost(cost.figure.amount, cost.figure.currency)
  if (cost.basis === 'stated') return formatCallCost(cost.amount, cost.currency)
  return undefined
}

export function HostRecordDetail(props: {
  readonly record: HostRecord
  /** How the server costed the record. Absent when no report holds it. */
  readonly cost: HostCost | undefined
  readonly runs: readonly TimelineRun[]
  readonly events: readonly TimelineEvent[]
  /** Set where no row above names the call, so this has to. */
  readonly named?: boolean
}) {
  const run = () => props.runs.find((each) => String(each.runId) === String(props.record.runId))

  // The tool the call was made in, named off that tool call's own request.
  const toolName = () =>
    props.record.toolCallId === undefined
      ? undefined
      : props.events.find(
          (event) =>
            event.type === 'tool.call.requested' && event.toolCallId === props.record.toolCallId,
        )?.name

  return (
    <section class="rail-section outside-call">
      <Show when={props.named === true}>
        <p class="detail-type">
          <span class="kind" data-kind="record">
            outside call
          </span>{' '}
          {props.record.label}
        </p>
      </Show>
      <p class="rail-hint">
        {props.record.toolCallId === undefined ? 'Your' : 'Your tool’s'} code recorded this call.
        Whorl did not make it, so this is what your code wrote down.
      </p>

      <Fact label="kind">{props.record.kind}</Fact>
      <Show when={props.record.outcome} keyed>
        {(outcome) => <Fact label="outcome">{outcome}</Fact>}
      </Show>
      <Show when={props.cost} keyed>
        {(cost) => (
          <>
            <Show when={amountOf(cost)} keyed>
              {(amount) => <Fact label="cost">{amount}</Fact>}
            </Show>
            <Fact label="priced from">{hostCostWords(cost)}</Fact>
          </>
        )}
      </Show>
      {/* A stated cost is this same amount, and the line above has it already. */}
      <Show when={props.cost?.basis === 'stated' ? undefined : props.record.costUsd} keyed>
        {(amount) => (
          <Fact label="cost your code gave" hint="Recorded as costUsd, in US dollars.">
            {formatCallCost(amount, 'USD')}
          </Fact>
        )}
      </Show>
      <Show when={props.record.modelUsage} keyed>
        {(used) => (
          <>
            <Fact
              label="model"
              hint="The model your code called, and under it the tokens it used. Recorded as modelUsage."
            >
              {used.providerId}/{used.model}
            </Fact>
            <For each={Object.entries(used.usage)}>
              {([name, count]) => (
                <Fact label={name}>{typeof count === 'number' ? formatInt(count) : ''}</Fact>
              )}
            </For>
          </>
        )}
      </Show>
      <For each={props.record.spend}>
        {(spent) => (
          <Fact label="spend" hint="A quantity the call used that is not tokens.">
            {spent.meter} × {spent.quantity}
          </Fact>
        )}
      </For>
      <Fact label="started">{clockTime(props.record.ts)} UTC</Fact>
      <Show when={tookMs(props.record) !== undefined}>
        <Fact label="took">{formatExactMs(tookMs(props.record))}</Fact>
      </Show>
      <For each={Object.entries(props.record.facts ?? {})}>
        {([label, value]) => <Fact label={label}>{String(value)}</Fact>}
      </For>
      <Show when={props.record.payload !== undefined}>
        <JsonView value={props.record.payload} />
      </Show>
      <Show when={props.record.toolCallId} keyed>
        {(callId) => (
          <Fact label="made in">
            {toolName() ?? 'a tool call'} · {callId}
          </Fact>
        )}
      </Show>
      <Fact label="run">
        {run() === undefined ? '' : `run ${run()?.sequence} · `}
        {String(props.record.runId)}
        {props.record.stepIndex === undefined ? '' : ` · step ${props.record.stepIndex}`}
      </Fact>
      <Fact label="id">{props.record.id}</Fact>
    </section>
  )
}
