/**
 * The side panel for one model call.
 *
 * A strip across the top holds the call's headline figures and stays put.
 * Under it are five tabs, one per question a developer asks of a call. Request
 * is what was sent. Response is what came back. Usage is the tokens and what
 * they cost. Timing is where the time went. Diff is what changed since the
 * request before.
 *
 * Every label is the name of the field the value was read from, and every
 * value is the recorded one. A figure worked out from two timestamps names
 * both in its hover.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '@rrharvey/whorl-devtools'
import { createMemo, For, Match, Show, Switch } from 'solid-js'
import {
  guardrailCheck,
  inputTotal,
  stepEventLines,
  usageLines,
  type CallDetail,
  type Phase,
} from '../call.js'
import { guardrailBadge, textOf, type Thing } from '../chat.js'
import { Badge } from '../components/Badge.jsx'
import { ContentParts } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { describeEvent, stopPhrase } from '../event-detail.js'
import { contextUpTo, type Context } from '../folds.js'
import {
  formatCallCost,
  formatExactBytes,
  formatExactMs,
  formatInt,
  formatRate,
  formatShare,
} from '../format.js'
import { findReport } from '../run-report.js'
import { buildTrace } from '../trace.js'
import { DiffTab, type StepRef } from './DiffTab.jsx'
import {
  Callout,
  CliFoot,
  Exact,
  PanelHead,
  PanelTabs,
  Recorded,
  Strip,
  type PanelFrame,
  type PanelTab,
  type StripCell,
} from './pieces.jsx'
import { RequestTab } from './RequestTab.jsx'
import { Fact, type RunAnswers } from './RunSections.jsx'

export type CallTab = 'request' | 'response' | 'usage' | 'timing' | 'diff'

export const CALL_TABS: readonly PanelTab<CallTab>[] = [
  { id: 'request', label: 'Request' },
  { id: 'response', label: 'Response' },
  { id: 'usage', label: 'Usage' },
  { id: 'timing', label: 'Timing' },
  { id: 'diff', label: 'Diff' },
]

type Call = CallDetail<TimelineEvent>

/** A retry's fallback reason, in words. */
function fallbackWords(reason: string | undefined): string {
  if (reason === 'tool-calls') return 'the step asked for tools'
  if (reason === 'limit') return 'the check used every retry'
  if (reason === 'max-steps') return 'the run had no step left'
  return reason ?? ''
}

/** The text of a withheld part, when it was recorded inline. */
function withheldText(part: unknown): string | undefined {
  if (typeof part !== 'object' || part === null) return undefined
  const data: unknown = (part as { readonly data?: unknown }).data
  return typeof data === 'string' ? data : undefined
}

/** The figures every tab of a call keeps in view. */
function stripOf(call: Call, rebuilt: string | undefined): readonly StripCell[] {
  const cells: StripCell[] = []
  cells.push({
    label: call.failed ? 'outcome' : 'stopReason',
    value: call.response === undefined ? 'open' : call.failed ? 'failed' : (call.stopReason ?? '—'),
    bad: call.failed,
    hint:
      call.response === undefined
        ? 'No response has been recorded for this call yet.'
        : call.failed
          ? (call.failure?.message ?? 'The call failed.')
          : `The model stopped because ${stopPhrase(call.stopReason ?? '')}.`,
  })
  const usage = call.usage
  const token = (label: string, value: number | undefined, hint: string): void => {
    if (value !== undefined) cells.push({ label, value: formatInt(value), hint })
  }
  token('inputTokens', usage?.inputTokens, 'Tokens the request sent that the cache did not cover.')
  token(
    'cacheReadTokens',
    usage?.cacheReadTokens,
    'Tokens the provider read from its cache and did not process again.',
  )
  token(
    'cacheWriteTokens',
    usage?.cacheWriteTokens,
    'Tokens the provider wrote to its cache for a later request to read.',
  )
  token('outputTokens', usage?.outputTokens, 'Tokens the model wrote.')
  const cost = call.priced?.cost
  if (cost?.state === 'priced') {
    cells.push({
      label: 'cost',
      value: formatCallCost(cost.amount, cost.currency),
      hint: `Priced under price sheet ${cost.priceSheetVersion}.`,
    })
  } else if (cost !== undefined && cost.reason !== 'no-usage') {
    cells.push({ label: 'cost', value: 'unpriced', hint: `No price: ${cost.reason}.` })
  }
  if (call.latencyMs !== undefined) {
    cells.push({
      label: 'latency',
      value: formatExactMs(call.latencyMs),
      hint: 'model.request.started to the response event, retries and their waits included.',
    })
  }
  const first = call.phases.find((phase) => phase.kind === 'first-token')
  if (first !== undefined) {
    cells.push({ label: 'first token', value: formatExactMs(first.ms), hint: first.from })
  }
  if (call.retries.length > 0) {
    cells.push({
      label: 'retries',
      value: String(call.retries.length),
      bad: true,
      hint: 'model.request.retried events in this call.',
    })
  }
  if (rebuilt !== undefined) {
    cells.push({
      label: 'rebuild',
      value: rebuilt,
      bad: rebuilt === 'mismatch',
      hint: 'Whether the request rebuilt from the record has the recorded hash.',
    })
  }
  return cells
}

/** What came back: the stop reason, the reply as recorded, and anything that went wrong. */
function ResponseTab(props: {
  readonly call: Call
  readonly tree: ConversationTreeView
  readonly conversationId: string
  readonly onInspect: (thing: Thing) => void
}) {
  const reply = createMemo(() => {
    const nodeId = props.call.replyNodeId
    return nodeId === undefined
      ? undefined
      : props.tree.nodes.find((node) => node.nodeId === nodeId)
  })
  return (
    <div class="tab-body">
      <Show
        when={props.call.response}
        fallback={<p class="rail-hint">No response has been recorded for this step.</p>}
      >
        <Show when={props.call.failure} keyed>
          {(failure) => (
            <Callout kind="bad">
              <span class="mono">model.response.failed</span>
              <Show when={failure.code}>
                <span class="mono"> · code {failure.code}</span>
              </Show>
              <Show when={failure.status !== undefined}>
                <span class="mono"> · status {failure.status}</span>
              </Show>
              <Show when={failure.message}>
                <span class="callout-detail">{failure.message}</span>
              </Show>
            </Callout>
          )}
        </Show>
        <Show when={props.call.stopReason} keyed>
          {(stop) => (
            <Fact label="stopReason" hint={`The model stopped because ${stopPhrase(stop)}.`}>
              {stop}
            </Fact>
          )}
        </Show>
        <Show when={props.call.deltaCount !== undefined}>
          <Fact label="deltaCount" hint="How many pieces the answer arrived in.">
            {formatInt(props.call.deltaCount ?? 0)}
          </Fact>
        </Show>
        <Show when={props.call.retries.length > 0}>
          <Fact label="retries" hint="Attempts that failed and were sent again first.">
            {props.call.retries.length}
          </Fact>
        </Show>
      </Show>

      <Show when={reply()} keyed>
        {(node) => (
          <div class="req-group">
            <p class="mono req-group-title">
              message.appended ·{' '}
              <button
                type="button"
                class="link-button mono"
                onClick={() => props.onInspect({ kind: 'message', nodeId: node.nodeId })}
              >
                {node.nodeId}
              </button>
              <Show when={node.interrupted}>
                <span class="mark mark-dev">interrupted</span>
              </Show>
            </p>
            <Show when={node.parts.length > 0}>
              <Show when={textOf(node)} keyed fallback={<ContentParts parts={node.parts} />}>
                {(words) => <Exact text={words} />}
              </Show>
            </Show>
            <For each={node.toolCalls}>
              {(asked) => (
                <div class="blk-part">
                  <p class="blk-part-meta mono">
                    tool call · {asked.name} ·{' '}
                    <button
                      type="button"
                      class="link-button mono"
                      onClick={() =>
                        props.onInspect({ kind: 'tool', toolCallId: asked.toolCallId })
                      }
                    >
                      {asked.toolCallId}
                    </button>
                  </p>
                  <Recorded parts={[asked.arguments]} label="arguments" />
                </div>
              )}
            </For>
          </div>
        )}
      </Show>

      <For each={props.call.guardrails.map(guardrailCheck)}>
        {(check, at) => (
          <div class="req-group">
            <p class="mono req-group-title">
              guardrail.evaluated · {check.guardrailId ?? '?'}
              <Show when={check.guardrailVersion}> v{check.guardrailVersion}</Show>
              {/* Checks run in the order the host listed them, each on the text the one before let through. */}
              <Show when={props.call.guardrails.length > 1}>
                <span class="dim">
                  {' '}
                  · check {at() + 1} of {props.call.guardrails.length}
                </span>
              </Show>
            </p>
            <Fact label="verdict" hint="What the check decided about the model's text.">
              <Badge kind={guardrailBadge(check.verdict).kind}>{check.verdict}</Badge>
            </Fact>
            <Show when={check.fromToolCall} keyed>
              {(toolCallId) => (
                <Fact
                  label="subject"
                  hint="This check judged the text a tool's result offered to end the turn with, not the model's reply."
                >
                  ending from{' '}
                  <button
                    type="button"
                    class="link-button mono"
                    onClick={() => props.onInspect({ kind: 'tool', toolCallId })}
                  >
                    {toolCallId}
                  </button>
                </Fact>
              )}
            </Show>
            <Show when={check.retry} keyed>
              {(retry) => (
                <Fact
                  label="retry"
                  hint="What the loop did with the retry. retried: the step ran again with the note. Its text is kept on this event for review, and never sent to the client or put in the conversation. fallback: the loop could not retry and used the check's fallback verdict."
                >
                  <Badge kind={retry.outcome === 'retried' ? 'unavailable' : 'muted'}>
                    {retry.outcome}
                  </Badge>
                  <Show when={retry.applied}> · applied {retry.applied}</Show>
                  <Show when={retry.fallbackReason}>
                    {' '}
                    · because {fallbackWords(retry.fallbackReason)}
                  </Show>
                  <Show when={retry.maxRetries !== undefined}>
                    <span class="dim">
                      {' '}
                      · {retry.retriesUsed ?? 0} of {retry.maxRetries} retries used before
                    </span>
                  </Show>
                </Fact>
              )}
            </Show>
            <Show when={check.reasons.length > 0}>
              <Fact label="reasons" hint="The codes the host gave for its verdict.">
                {check.reasons.join(', ')}
              </Fact>
            </Show>
            <Show when={check.durationMs !== undefined}>
              <Fact
                label="durationMs"
                hint="How long check took, including any call the host made inside it."
              >
                {formatExactMs(check.durationMs)}
              </Fact>
            </Show>
            <Show when={check.headNodeId} keyed>
              {(nodeId) => (
                <Fact label="headNodeId" hint="The last node of the path the check read.">
                  <button
                    type="button"
                    class="link-button mono"
                    onClick={() => props.onInspect({ kind: 'message', nodeId })}
                  >
                    {nodeId}
                  </button>
                </Fact>
              )}
            </Show>
            <Show when={check.toolCallIds.length > 0}>
              <Fact label="toolCallIds" hint="The calls the model asked for beside the text.">
                <For each={check.toolCallIds}>
                  {(toolCallId) => (
                    <button
                      type="button"
                      class="link-button mono"
                      onClick={() => props.onInspect({ kind: 'tool', toolCallId })}
                    >
                      {toolCallId}{' '}
                    </button>
                  )}
                </For>
              </Fact>
            </Show>
            <Show
              when={withheldText(check.withheld)}
              keyed
              fallback={
                <Show when={check.verdict === 'allow'}>
                  <p class="rail-hint">
                    The check read the reply above and let it through unchanged.
                  </p>
                </Show>
              }
            >
              {(words) => (
                <>
                  <p class="micro-label">
                    withheld ·{' '}
                    {check.fromToolCall === undefined
                      ? 'the text this check was handed'
                      : 'the ending the tool offered'}
                    , kept here for review, never sent or put in the conversation
                  </p>
                  <Exact text={words} />
                </>
              )}
            </Show>
            <Show when={withheldText(check.note)} keyed>
              {(words) => (
                <>
                  <p class="micro-label">
                    note · what the host told the model before it wrote the step again
                  </p>
                  <Exact text={words} />
                </>
              )}
            </Show>
            <p class="rail-hint">
              The check is host code. A model call it made is not in this log. The host keys its own
              record of it by runId <span class="mono">{props.call.runId}</span>
              <Show when={check.event.stepId} keyed>
                {(stepId) => (
                  <>
                    {' '}
                    and stepId <span class="mono">{stepId}</span>
                  </>
                )}
              </Show>
              .
            </p>
            <JsonView value={check.event.payload} label="payload" />
          </div>
        )}
      </For>

      <Show when={props.call.missedToolCall !== undefined}>
        <div class="req-group">
          <p class="mono req-group-title">missedToolCall</p>
          <p class="rail-hint">
            The model wrote something shaped like a tool call that could not be read as one.
          </p>
          <JsonView value={props.call.missedToolCall} label="missedToolCall" />
        </div>
      </Show>

      <Show when={props.call.providerUsage !== undefined}>
        <div class="req-group">
          <p class="mono req-group-title">usage.provider</p>
          <p class="rail-hint">The provider's usage object, as it sent it.</p>
          <JsonView value={props.call.providerUsage} label="usage.provider" />
        </div>
      </Show>

      <CliFoot
        command={`whorl runs trace ${props.call.runId} --step ${props.call.stepIndex} --conversation ${props.conversationId}`}
      />
    </div>
  )
}

/** Tokens by usage field, each with its rate and cost, and the run's bill call by call. */
function UsageTab(props: {
  readonly call: Call
  readonly events: readonly TimelineEvent[]
  readonly timeline: ConversationTimeline
  readonly conversationId: string
  readonly onInspect: (thing: Thing) => void
}) {
  const lines = () => usageLines(props.call)
  const cost = () => props.call.priced?.cost
  const currency = () => {
    const found = cost()
    return found?.state === 'priced' ? found.currency : (props.timeline.priceSheet?.currency ?? '')
  }
  const sent = () => inputTotal(props.call.usage)
  // The run's model calls in order, each with the bill so far.
  const running = createMemo(() => {
    const report = findReport(props.timeline.reports, props.call.runId)
    // The run's own model calls. A run beneath has its own bill.
    const rows = report === undefined ? [] : buildTrace(report).rows
    let total = 0
    return rows.flatMap((row) => {
      if (row.kind !== 'model' || row.depth !== 0 || row.thing === undefined) return []
      const figure = row.cost?.kind === 'figure' ? row.cost.figure : undefined
      const amount = figure?.state === 'priced' ? figure.amount : undefined
      if (amount !== undefined) total += amount
      return [{ row, thing: row.thing, amount, total }]
    })
  })
  return (
    <div class="tab-body">
      <Show
        when={props.call.usage}
        fallback={<p class="rail-hint">The provider reported no usage for this call.</p>}
      >
        <table class="ptable">
          <thead>
            <tr>
              <th>usage.normalized</th>
              <th class="num">tokens</th>
              <th class="num">rate</th>
              <th class="num">cost</th>
            </tr>
          </thead>
          <tbody>
            <For each={lines()}>
              {(line) => (
                <tr>
                  <td class="mono">{line.field}</td>
                  <td class="num mono">
                    {line.tokens === undefined ? '—' : formatInt(line.tokens)}
                  </td>
                  <td class="num mono">{formatRate(line.ratePerMillion, currency())}</td>
                  <td class="num mono">{line.cost === undefined ? '—' : line.cost.toFixed(6)}</td>
                </tr>
              )}
            </For>
          </tbody>
          <tfoot>
            <tr>
              <td>total</td>
              <td class="num mono">{formatInt(sent() + (props.call.usage?.outputTokens ?? 0))}</td>
              <td />
              <td class="num mono">
                <Show when={cost()?.state === 'priced' ? cost() : undefined} keyed fallback="—">
                  {(found) =>
                    'amount' in found ? formatCallCost(found.amount, found.currency) : ''
                  }
                </Show>
              </td>
            </tr>
          </tfoot>
        </table>
        <Show when={cost()} keyed>
          {(found) => (
            <Show
              when={found.state === 'priced'}
              fallback={
                <Fact label="cost" hint="Why this call has no price.">
                  unpriced · {'reason' in found ? found.reason : ''}
                  {'field' in found && found.field !== undefined ? ` · ${found.field}` : ''}
                </Fact>
              }
            >
              <Fact
                label="priceSheetVersion"
                hint="The price sheet the rates and the cost came from."
              >
                {found.priceSheetVersion}
              </Fact>
            </Show>
          )}
        </Show>
        <Fact
          label="request tokens"
          hint="inputTokens + cacheReadTokens + cacheWriteTokens. This takes inputTokens to leave out the tokens the cache covered."
        >
          {formatInt(sent())}
        </Fact>
        <Fact label="cache share" hint="cacheReadTokens as a share of the request's tokens.">
          {formatShare(props.call.usage?.cacheReadTokens ?? 0, sent())}
        </Fact>
      </Show>
      <Show when={props.call.renderedBytes !== undefined}>
        <Fact label="renderedBytes" hint="The size of the request body, off model.request.started.">
          {formatExactBytes(props.call.renderedBytes ?? 0)}
        </Fact>
      </Show>
      <Show when={props.call.deltaCount !== undefined}>
        <Fact label="deltaCount" hint="How many pieces the answer arrived in.">
          {formatInt(props.call.deltaCount ?? 0)}
        </Fact>
      </Show>

      <Show when={running().length > 1}>
        <div class="req-group">
          <p class="mono req-group-title">this run, call by call</p>
          <table class="ptable">
            <thead>
              <tr>
                <th>step</th>
                <th class="num">request tokens</th>
                <th class="num">outputTokens</th>
                <th class="num">cost</th>
                <th class="num">run so far</th>
              </tr>
            </thead>
            <tbody>
              <For each={running()}>
                {(each) => (
                  <tr
                    class="ptable-pick"
                    classList={{ current: each.row.stepIndex === props.call.stepIndex }}
                    onClick={() => props.onInspect(each.thing)}
                  >
                    <td class="mono">{each.row.stepIndex}</td>
                    <td class="num mono">
                      {formatInt(
                        (each.row.inputTokens ?? 0) +
                          (each.row.cacheReadTokens ?? 0) +
                          (each.row.cacheWriteTokens ?? 0),
                      )}
                    </td>
                    <td class="num mono">{formatInt(each.row.outputTokens ?? 0)}</td>
                    <td class="num mono">
                      {each.amount === undefined ? '—' : each.amount.toFixed(6)}
                    </td>
                    <td class="num mono">{each.total.toFixed(6)}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>

      <CliFoot
        command={`whorl runs cost ${props.call.runId} --conversation ${props.conversationId}`}
      />
    </div>
  )
}

/** A bar as long as the call, cut into the stretches the record can tell apart. */
function PhaseBar(props: { readonly phases: readonly Phase[] }) {
  return (
    <div class="phasebar" aria-hidden="true">
      <For each={props.phases}>
        {(phase) => (
          <span
            class={`phase phase-${phase.kind}`}
            style={{ 'flex-grow': String(Math.max(phase.ms, 1)) }}
            title={`${phase.label} · ${formatExactMs(phase.ms)}`}
          />
        )}
      </For>
    </div>
  )
}

/** Where the time went: the stretches of the call, its retries, and its events in order. */
function TimingTab(props: { readonly call: Call; readonly conversationId: string }) {
  const whole = () => props.call.phases.reduce((sum, phase) => sum + phase.ms, 0)
  const streaming = () => props.call.phases.find((phase) => phase.kind === 'streaming')
  const rate = (): { readonly value: string; readonly hint: string } | undefined => {
    const measured = props.call.priced?.outputTokensPerSecond
    if (measured !== undefined) {
      return {
        value: measured.toFixed(1),
        hint: 'outputTokens over the time from firstTokenAt to lastTokenAt.',
      }
    }
    const stretch = streaming()
    const output = props.call.usage?.outputTokens
    if (stretch === undefined || output === undefined || stretch.ms <= 0) return undefined
    return {
      value: (output / (stretch.ms / 1000)).toFixed(1),
      hint: `outputTokens over ${stretch.from}.`,
    }
  }
  return (
    <div class="tab-body">
      <Show
        when={props.call.phases.length > 0}
        fallback={
          <p class="rail-hint">
            No request was recorded for this step, so there is no time to split.
          </p>
        }
      >
        <PhaseBar phases={props.call.phases} />
        <table class="ptable">
          <thead>
            <tr>
              <th>phase</th>
              <th class="num">ms</th>
              <th class="num">share</th>
              <th>measured from</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.call.phases}>
              {(phase) => (
                <tr>
                  <td>
                    <span class={`phase-dot phase-${phase.kind}`} />
                    {phase.label}
                  </td>
                  <td class="num mono">{formatInt(phase.ms)}</td>
                  <td class="num mono">{formatShare(phase.ms, whole())}</td>
                  <td class="mono dim">{phase.from}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
      <Show when={props.call.latencyMs !== undefined}>
        <Fact
          label="latency"
          hint="model.request.started to the response event, retries and their waits included."
        >
          {formatExactMs(props.call.latencyMs)}
        </Fact>
      </Show>
      <Show when={rate()} keyed>
        {(found) => (
          <Fact label="output tokens / s" hint={found.hint}>
            {found.value}
          </Fact>
        )}
      </Show>
      <Show when={props.call.firstTokenAt === undefined && props.call.response !== undefined}>
        <p class="rail-hint">
          The provider reported no <code>firstTokenAt</code>, so the time to the first token and the
          streaming time cannot be told apart.
        </p>
      </Show>

      <Show when={props.call.retries.length > 0}>
        <div class="req-group">
          <p class="mono req-group-title">model.request.retried · {props.call.retries.length}</p>
          <table class="ptable">
            <thead>
              <tr>
                <th class="num">attempt</th>
                <th>code</th>
                <th class="num">status</th>
                <th class="num">retryAfterMs</th>
                <th class="num">delayMs</th>
                <th>message</th>
              </tr>
            </thead>
            <tbody>
              <For each={props.call.retries}>
                {(retry) => (
                  <tr>
                    <td class="num mono">{retry.attempt ?? '—'}</td>
                    <td class="mono">{retry.code ?? '—'}</td>
                    <td class="num mono">{retry.status ?? '—'}</td>
                    <td class="num mono">
                      {retry.retryAfterMs === undefined ? '—' : formatInt(retry.retryAfterMs)}
                    </td>
                    <td class="num mono">
                      {retry.delayMs === undefined ? '—' : formatInt(retry.delayMs)}
                    </td>
                    <td>{retry.message ?? ''}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Show>

      <div class="req-group">
        <p class="mono req-group-title">events of this step · {props.call.events.length}</p>
        <table class="ptable">
          <thead>
            <tr>
              <th class="num" title="Milliseconds since the step's first event.">
                at
              </th>
              <th class="num" title="Milliseconds since the event before.">
                gap
              </th>
              <th>type</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <For each={stepEventLines(props.call.events)}>
              {(line) => (
                <tr>
                  <td class="num mono">{formatInt(line.offsetMs)}</td>
                  <td class="num mono">
                    {line.gapMs === undefined ? '' : `+${formatInt(line.gapMs)}`}
                  </td>
                  <td class="mono">{line.event.type}</td>
                  <td class="dim">{describeEvent(line.event.type, line.event.payload)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>

      <CliFoot
        command={`whorl runs trace ${props.call.runId} --step ${props.call.stepIndex} --conversation ${props.conversationId}`}
      />
    </div>
  )
}

/**
 * What the record alone says one model call was sent. The context is read as
 * of the step's request, so the reply the call produced is left off the end.
 * The model wrote that message and never read it.
 */
function contextBefore(
  events: readonly TimelineEvent[],
  call: Call,
  nodes: ConversationTreeView['nodes'],
): Context {
  const at = call.request ?? call.assembled ?? call.events[0]
  const index = at === undefined ? -1 : events.indexOf(at)
  return contextUpTo(events, index, nodes)
}

export function CallPanel(props: {
  readonly conversationId: string
  readonly call: Call
  /** "run 2", in the conversation's own numbering. */
  readonly runLabel: string
  /** The events of the path on screen. */
  readonly events: readonly TimelineEvent[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly answers: RunAnswers
  readonly tab: CallTab
  readonly onTab: (tab: CallTab) => void
  /** The step the Diff tab compares with. */
  readonly previous: StepRef | undefined
  readonly frame: PanelFrame
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
}) {
  const thing = (): Thing => ({
    kind: 'call',
    runId: props.call.runId,
    stepIndex: props.call.stepIndex,
  })
  const here = (): StepRef => ({
    runId: props.call.runId,
    stepIndex: props.call.stepIndex,
    label: `${props.runLabel} · step ${props.call.stepIndex}`,
  })
  return (
    <>
      <PanelHead
        kind="model call"
        title={props.call.model ?? 'model call'}
        hint={`${here().label}${props.call.providerId === undefined ? '' : ` · ${props.call.providerId}`}`}
        frame={props.frame}
      />
      <Strip cells={stripOf(props.call, props.answers.request?.status)} />
      <PanelTabs tabs={CALL_TABS} active={props.tab} onSelect={props.onTab} />
      <Switch>
        <Match when={props.tab === 'request'}>
          <RequestTab
            conversationId={props.conversationId}
            runId={props.call.runId}
            stepIndex={props.call.stepIndex}
            request={props.answers.request}
            loading={props.answers.requestLoading}
            error={props.answers.requestError}
            context={contextBefore(props.events, props.call, props.tree.nodes)}
            slots={props.answers.slots?.steps.find(
              (step) => step.stepIndex === props.call.stepIndex,
            )}
            renderedBytes={props.call.renderedBytes}
            onInspect={props.onInspect}
          />
        </Match>
        <Match when={props.tab === 'response'}>
          <ResponseTab
            call={props.call}
            tree={props.tree}
            conversationId={props.conversationId}
            onInspect={props.onInspect}
          />
        </Match>
        <Match when={props.tab === 'usage'}>
          <UsageTab
            call={props.call}
            events={props.events}
            timeline={props.timeline}
            conversationId={props.conversationId}
            onInspect={props.onInspect}
          />
        </Match>
        <Match when={props.tab === 'timing'}>
          <TimingTab call={props.call} conversationId={props.conversationId} />
        </Match>
        <Match when={props.tab === 'diff'}>
          <DiffTab
            conversationId={props.conversationId}
            current={here()}
            previous={props.previous}
            request={props.answers.request}
            requestLoading={props.answers.requestLoading}
            requestError={props.answers.requestError}
            previousRequest={props.answers.previous}
            previousLoading={props.answers.previousLoading}
            previousError={props.answers.previousError}
            cacheReadTokens={props.call.usage?.cacheReadTokens}
          />
        </Match>
      </Switch>
      <div class="insp-sec insp-deeper">
        <button
          type="button"
          class="link-button"
          onClick={() => props.onInspect({ kind: 'run', runId: props.call.runId })}
        >
          {props.runLabel}
        </button>
        <button type="button" class="link-button" onClick={() => props.onShowEvents(thing())}>
          show events
        </button>
      </div>
    </>
  )
}
