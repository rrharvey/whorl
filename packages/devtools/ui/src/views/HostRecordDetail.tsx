/**
 * An outside call: work a tool's code did outside Whorl and recorded, such as
 * a paid search.
 *
 * Whorl did not make the call and kept no events of it. So the first line says
 * where the record came from, and what follows is the record as that code
 * wrote it: what it cost and how that was worked out, when it ran, the facts
 * it chose to keep, and the payload.
 *
 * A record that is a model call also shows what it asked and what came back,
 * in the same order as one of Whorl's own model calls. Whorl holds no hash of
 * that request, so the section says the code wrote it down and claims nothing
 * more. Every text shows as the record holds it.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord, TimelineRun } from '../../../dist/index.js'
import type {
  HostModelAttempt,
  HostModelCall,
  HostModelFailure,
  HostModelPart,
} from '@rharvey/whorl/metrics'
import type { TimelineEvent } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import { JsonView } from '../components/JsonView.jsx'
import { clockTime, stopPhrase } from '../event-detail.js'
import { formatCallCost, formatExactMs, formatInt } from '../format.js'
import { tookMs } from '../host-rows.js'
import type { HostCost } from '../trace.js'
import { Callout, Exact } from './pieces.jsx'
import { Fact, Section } from './RunSections.jsx'
import { hostCostWords } from './trace-cells.js'

/** The amount behind a record's cost, in full, when there is one. */
function amountOf(cost: HostCost): string | undefined {
  if (cost.basis === 'priced') return formatCallCost(cost.figure.amount, cost.figure.currency)
  if (cost.basis === 'stated') return formatCallCost(cost.amount, cost.currency)
  return undefined
}

/** One part of a message, with its text exactly as the record holds it. */
function Part(props: { readonly part: HostModelPart }) {
  const part = props.part
  switch (part.kind) {
    case 'text': {
      return <Exact text={part.text} />
    }
    case 'tool-call': {
      return (
        <>
          <p class="ctx-text mono">
            tool call · {part.name} · {part.toolCallId}
          </p>
          <Exact text={part.arguments} />
        </>
      )
    }
    case 'tool-result': {
      return (
        <>
          <p class="ctx-text mono">
            tool result · {part.toolCallId}
            {part.isError === true ? ' · error' : ''}
          </p>
          <Exact text={part.content} />
        </>
      )
    }
    case 'other': {
      return <p class="rail-hint">A {part.type} part. Your code did not copy what it held.</p>
    }
    default: {
      // A record is a host's JSON, so a kind this build has no word for can arrive.
      return <p class="rail-hint">A part of a kind these dev tools do not know.</p>
    }
  }
}

/** One message: who spoke, beside each part in order. */
function Message(props: { readonly role: string; readonly parts: readonly HostModelPart[] }) {
  return (
    <div class="ctx-msg">
      <span class="ctx-role mono">{props.role}</span>
      <div class="ctx-body">
        <For each={props.parts}>{(part) => <Part part={part} />}</For>
      </div>
    </div>
  )
}

/** One attempt that failed, or the failure that ended the call, on one line. */
function failureWords(failed: HostModelAttempt | HostModelFailure): string {
  const waited = 'delayMs' in failed ? failed.delayMs : undefined
  return [
    failed.status === undefined ? undefined : `status ${failed.status}`,
    failed.code,
    waited === undefined ? undefined : `waited ${formatExactMs(waited)}`,
    failed.message,
  ]
    .filter((word) => word !== undefined)
    .join(' · ')
}

/** What a recorded model call asked, what came back, and each attempt that failed. */
function ModelCallSections(props: { readonly call: HostModelCall }) {
  return (
    <>
      <Show when={props.call.request} keyed>
        {(request) => (
          <Section title="Request">
            <Callout kind="note">
              Your code wrote this request down. Whorl did not send it, so it cannot check it
              against what the model was sent.
            </Callout>
            <Show when={request.system} keyed>
              {(system) => <Message role="system" parts={[{ kind: 'text', text: system }]} />}
            </Show>
            <For each={request.messages}>
              {(message) => <Message role={message.role} parts={message.parts} />}
            </For>
            <Show when={request.tools} keyed>
              {(tools) => (
                <Fact label="tools" hint="The names of the tools the request offered.">
                  {tools.join(', ')}
                </Fact>
              )}
            </Show>
            <For each={Object.entries(request.modelSettings ?? {})}>
              {([name, value]) => (
                <Fact field={name}>
                  {typeof value === 'object' ? JSON.stringify(value) : value}
                </Fact>
              )}
            </For>
          </Section>
        )}
      </Show>
      <Show when={props.call.response} keyed>
        {(response) => (
          <Section title="Response">
            <Show when={response.stopReason} keyed>
              {(stop) => (
                <Fact field="stopReason" hint={`The model stopped because ${stopPhrase(stop)}.`}>
                  {stop} · {stopPhrase(stop)}
                </Fact>
              )}
            </Show>
            <Show when={response.parts} keyed>
              {(parts) => <Message role="assistant" parts={parts} />}
            </Show>
          </Section>
        )}
      </Show>
      <Show when={(props.call.attempts ?? []).length > 0}>
        <Section title="Retries">
          <For each={props.call.attempts}>
            {(attempt, at) => (
              <Fact label={`attempt ${at() + 1}`} hint="An attempt that failed and was sent again.">
                {clockTime(attempt.ts)} UTC
                {failureWords(attempt) === '' ? '' : ` · ${failureWords(attempt)}`}
              </Fact>
            )}
          </For>
        </Section>
      </Show>
      <Show when={props.call.failure} keyed>
        {(failure) => (
          <Section title="Failure">
            <Fact label="failed with" hint="Why the call ended in an error.">
              {failureWords(failure)}
            </Fact>
          </Section>
        )}
      </Show>
    </>
  )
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
          <Fact field="costUsd" hint="In US dollars.">
            {formatCallCost(amount, 'USD')}
          </Fact>
        )}
      </Show>
      <Show when={props.record.modelUsage} keyed>
        {(used) => (
          <>
            <Fact
              field="modelUsage"
              hint="The model your code called, and under it the tokens it used."
            >
              {used.providerId}/{used.model}
            </Fact>
            <For each={Object.entries(used.usage)}>
              {([name, count]) => (
                <Fact field={name}>{typeof count === 'number' ? formatInt(count) : ''}</Fact>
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
      <Show when={props.record.modelCall} keyed>
        {(call) => <ModelCallSections call={call} />}
      </Show>
      <Show when={props.record.input !== undefined}>
        <Section title="Input">
          <JsonView value={props.record.input} />
        </Section>
      </Show>
      <Show when={props.record.output !== undefined}>
        <Section title="Output">
          <JsonView value={props.record.output} />
        </Section>
      </Show>
      <Show when={props.record.payload !== undefined}>
        <Section title="Payload">
          <JsonView value={props.record.payload} />
        </Section>
      </Show>
    </section>
  )
}
