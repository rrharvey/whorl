/**
 * The side panel for one tool call: what the model asked for, what came back,
 * and how the time went between the call's events.
 *
 * Its strip also shows what the call's report says: how much of the call's
 * time went to the host's outside calls, how much was the handler's own, and
 * what everything under the call cost.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord, TimelineEvent } from '@rrharvey/whorl-devtools'
import { For, Match, Show, Switch } from 'solid-js'
import { stepEventLines } from '../call.js'
import type { ChatToolCall, Thing } from '../chat.js'
import { describeEvent } from '../event-detail.js'
import { formatExactBytes, formatExactMs, formatInt, formatRollup } from '../format.js'
import { costGaps, type ToolCallNode } from '../run-report.js'
import {
  Callout,
  CliFoot,
  Exact,
  HostRecordLine,
  PanelHead,
  PanelTabs,
  Recorded,
  Strip,
  toolWord,
  type PanelFrame,
  type PanelTab,
  type StripCell,
} from './pieces.jsx'
import { Fact } from './RunSections.jsx'

export type ToolTab = 'input' | 'output' | 'timing'

export const TOOL_TABS: readonly PanelTab<ToolTab>[] = [
  { id: 'input', label: 'Input' },
  { id: 'output', label: 'Output' },
  { id: 'timing', label: 'Timing' },
]

type Call = ChatToolCall<TimelineEvent>

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/** A field of the first of the call's events of one type, when it is of the wanted kind. */
function fieldOf(call: Call, type: string, name: string): unknown {
  const event = call.events.find((each) => each.type === type)
  return fields(event?.payload)[name]
}

/** The batch the call ran in, as its `tool.call.started` states it. */
export function batchOf(
  call: Call,
): { readonly toolCallIds: readonly string[]; readonly concurrency: number } | undefined {
  const batch = fields(fieldOf(call, 'tool.call.started', 'batch'))
  const ids = batch['toolCallIds']
  const concurrency = batch['concurrency']
  if (!Array.isArray(ids) || typeof concurrency !== 'number') return undefined
  const toolCallIds = ids.filter((id): id is string => typeof id === 'string')
  return toolCallIds.length > 1 ? { toolCallIds, concurrency } : undefined
}

function stripOf(call: Call, node: ToolCallNode | undefined): readonly StripCell[] {
  const cells: StripCell[] = [
    {
      label: 'outcome',
      value: toolWord(call),
      bad: call.status !== 'open' && (call.status !== 'completed' || call.isError),
      hint: 'How the last event of the call ended it. "open" means nothing has ended it yet.',
    },
  ]
  if (call.durationMs !== undefined) {
    cells.push({
      label: 'durationMs',
      value: formatExactMs(call.durationMs),
      hint: 'How long the tool ran, by its own measure.',
    })
  }
  const fulfilled = fields(fieldOf(call, 'tool.call.completed', 'fulfilledBy'))['kind']
  if (typeof fulfilled === 'string') {
    cells.push({ label: 'fulfilledBy', value: fulfilled, hint: 'What produced the answer.' })
  }
  const batch = batchOf(call)
  if (batch !== undefined) {
    cells.push({
      label: 'batch',
      value: `${batch.toolCallIds.indexOf(call.toolCallId) + 1} of ${batch.toolCallIds.length}`,
      hint: `Ran at the same time as the other calls of its batch, at most ${batch.concurrency} at once.`,
    })
  }
  const effectful = fieldOf(call, 'tool.call.started', 'effectful')
  if (typeof effectful === 'boolean') {
    cells.push({
      label: 'effectful',
      value: String(effectful),
      hint: 'Whether the tool changes something.',
    })
  }
  if (node !== undefined) {
    if (node.outsideMs > 0) {
      cells.push({
        label: 'outside',
        value: formatExactMs(node.outsideMs),
        hint: "Time the host's records of outside calls cover inside this call, overlaps counted once.",
      })
    }
    if (node.ownMs !== undefined && (node.outsideMs > 0 || node.ownMs !== node.span.tookMs)) {
      cells.push({
        label: 'own',
        value: formatExactMs(node.ownMs),
        hint: "The handler's own time: the call's time less its outside calls and any run beneath it.",
      })
    }
    const spent = formatRollup(node.cost)
    if (spent !== undefined) {
      const gaps = costGaps(node.cost)
      cells.push({
        label: 'cost',
        value: spent,
        hint:
          gaps.length === 0
            ? "The host's records under this call and any run beneath it, added up."
            : `A floor, not the bill. Left out: ${gaps.join(', ')}.`,
        bad: !node.cost.complete,
      })
    }
  }
  if (call.arguments !== undefined) {
    cells.push({ label: 'arguments', value: formatExactBytes(call.arguments.bytes) })
  }
  if (call.result !== undefined) {
    const bytes = call.result.parts.reduce((sum, part) => sum + part.bytes, 0)
    cells.push({ label: 'result', value: formatExactBytes(bytes) })
  }
  return cells
}

/** The text of a recorded part, when the record holds it inline. */
function inlineText(part: { readonly kind: string } | undefined): string | undefined {
  return part !== undefined &&
    part.kind === 'inline' &&
    'text' in part &&
    typeof part.text === 'string'
    ? part.text
    : undefined
}

export function ToolPanel(props: {
  readonly conversationId: string
  readonly call: Call
  /** "run 2", in the conversation's own numbering. Empty when the call names no run. */
  readonly runLabel: string
  readonly hostRecords: readonly HostRecord[]
  /** The call's node in its run's report. Absent until the server has built one. */
  readonly node?: ToolCallNode | undefined
  readonly tab: ToolTab
  readonly onTab: (tab: ToolTab) => void
  readonly frame: PanelFrame
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
  readonly onOpenRecord: (id: string) => void
}) {
  const records = () =>
    props.hostRecords.filter((record) => record.toolCallId === props.call.toolCallId)
  const key = () => fieldOf(props.call, 'tool.call.started', 'idempotencyKey')
  return (
    <>
      <PanelHead
        kind="tool call"
        title={props.call.name}
        hint={[
          props.runLabel,
          props.call.stepIndex === undefined ? '' : `step ${props.call.stepIndex}`,
          props.call.toolCallId,
        ]
          .filter((part) => part !== '')
          .join(' · ')}
        frame={props.frame}
      />
      <Strip cells={stripOf(props.call, props.node)} />
      <PanelTabs tabs={TOOL_TABS} active={props.tab} onSelect={props.onTab} />
      <Switch>
        <Match when={props.tab === 'input'}>
          <div class="tab-body">
            <Fact label="toolCallId">{props.call.toolCallId}</Fact>
            <Fact label="name">{props.call.name}</Fact>
            <Show when={typeof key() === 'string' ? String(key()) : undefined} keyed>
              {(found) => (
                <Fact
                  label="idempotencyKey"
                  hint="The key the tool is handed so that running the call twice changes things once."
                >
                  {found}
                </Fact>
              )}
            </Show>
            <Show
              when={props.call.arguments}
              keyed
              fallback={<p class="rail-hint">The record holds no arguments for this call.</p>}
            >
              {(asked) => (
                <>
                  <Show when={inlineText(asked)} keyed>
                    {(text) => (
                      <div class="req-group">
                        <p class="mono req-group-title">
                          arguments · as the model wrote them · {formatExactBytes(asked.bytes)}
                        </p>
                        <Exact text={text} />
                      </div>
                    )}
                  </Show>
                  <div class="req-group">
                    <Recorded parts={[asked]} label="arguments" />
                  </div>
                </>
              )}
            </Show>
          </div>
        </Match>
        <Match when={props.tab === 'output'}>
          <div class="tab-body">
            <Show when={props.call.problem} keyed>
              {(problem) => (
                <Callout kind="bad">
                  <span class="mono">{props.call.status}</span>
                  <span class="callout-detail">{problem}</span>
                </Callout>
              )}
            </Show>
            <Show when={props.call.status === 'completed'}>
              <Fact label="isError" hint="Whether the tool marked its answer as a failure.">
                {String(props.call.isError)}
              </Fact>
            </Show>
            <Show
              when={props.call.result}
              keyed
              fallback={
                <Show when={props.call.status === 'open'}>
                  <p class="rail-hint">Nothing has answered this call yet.</p>
                </Show>
              }
            >
              {(result) => (
                <>
                  <Show
                    when={result.parts.length === 1 ? inlineText(result.parts[0]) : undefined}
                    keyed
                  >
                    {(text) => (
                      <div class="req-group">
                        <p class="mono req-group-title">result · as the model was sent it</p>
                        <Exact text={text} />
                      </div>
                    )}
                  </Show>
                  <div class="req-group">
                    <Recorded parts={result.parts} label="result" />
                  </div>
                </>
              )}
            </Show>
            <Show when={records().length > 0}>
              <div class="req-group">
                <p class="mono req-group-title">host records</p>
                <For each={records()}>
                  {(record) => <HostRecordLine record={record} onOpen={props.onOpenRecord} />}
                </For>
              </div>
            </Show>
          </div>
        </Match>
        <Match when={props.tab === 'timing'}>
          <div class="tab-body">
            <Show when={props.call.durationMs !== undefined}>
              <Fact label="durationMs" hint="How long the tool ran, by its own measure.">
                {formatExactMs(props.call.durationMs)}
              </Fact>
            </Show>
            <Show when={batchOf(props.call)} keyed>
              {(batch) => (
                <div class="req-group">
                  <p class="mono req-group-title">
                    ran alongside · at most {batch.concurrency} at once
                  </p>
                  <p class="rail-hint">
                    Its handler read the conversation from before the batch. Its outcome was written
                    once every call of the batch finished, in the order the model asked.
                  </p>
                  <For each={batch.toolCallIds.filter((id) => id !== props.call.toolCallId)}>
                    {(id) => (
                      <button
                        type="button"
                        class="link-button mono"
                        onClick={() => props.onInspect({ kind: 'tool', toolCallId: id })}
                      >
                        {id}
                      </button>
                    )}
                  </For>
                </div>
              )}
            </Show>
            <table class="ptable">
              <thead>
                <tr>
                  <th class="num" title="Milliseconds since the call's first event.">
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
        </Match>
      </Switch>
      <Show when={props.call.runId} keyed>
        {(runId) => (
          <CliFoot
            command={`whorl runs trace ${runId} --tool-call ${props.call.toolCallId} --conversation ${props.conversationId}`}
          />
        )}
      </Show>
      <div class="insp-sec insp-deeper">
        <Show when={props.call.runId !== undefined && props.call.stepIndex !== undefined}>
          <button
            type="button"
            class="link-button"
            onClick={() =>
              props.onInspect({
                kind: 'call',
                runId: props.call.runId ?? '',
                stepIndex: props.call.stepIndex ?? 0,
              })
            }
          >
            the model call that asked for it
          </button>
        </Show>
        <button
          type="button"
          class="link-button"
          onClick={() => props.onShowEvents({ kind: 'tool', toolCallId: props.call.toolCallId })}
        >
          show events
        </button>
      </div>
    </>
  )
}
