/**
 * The sections of one tool call in the inspector's outline: what the model
 * asked for, what came back, and how the time went between the call's events.
 *
 * Output also shows what the call's report says: how much of the call's time
 * went to the host's outside calls, how much was the handler's own, and what
 * everything under the call cost. It shows the slot writes the tool asked for
 * and what became of each.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord } from '../../../dist/index.js'
import type { TimelineEvent } from '../../../dist/advanced.js'
import { For, Match, Show, Switch } from 'solid-js'
import { stepEventLines } from '../call.js'
import { argumentsLine, type ChatToolCall, type Thing } from '../chat.js'
import { recordedPart } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { describeEvent } from '../event-detail.js'
import { formatExactBytes, formatExactMs, formatInt, formatRollup } from '../format.js'
import { costGaps, type ToolCallNode } from '../run-report.js'
import type { ToolSection } from '../outline.js'
import {
  Callout,
  CliFoot,
  Exact,
  ExactParts,
  HostRecordLine,
  Recorded,
  Strip,
  toolWord,
  type StripCell,
} from './pieces.jsx'
import { Fact } from './RunSections.jsx'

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

/** One line on what a section holds, for its row while it is shut. */
export function toolSectionSummary(call: Call, section: ToolSection): string {
  if (section === 'input') return argumentsLine(call.arguments)
  if (section === 'output') {
    if (call.status === 'open') return 'nothing has answered this call yet'
    const code = fieldOf(call, 'tool.call.failed', 'code')
    const parts: string[] = [toolWord(call)]
    if (typeof code === 'string') parts.push(`code ${code}`)
    if (call.problem !== undefined) parts.push(call.problem)
    const first = call.result?.parts[0]
    if (first?.kind === 'inline') {
      const line = first.text.split('\n').find((each) => each.trim() !== '') ?? ''
      parts.push(line.length > 90 ? `${line.slice(0, 90)}…` : line)
    }
    const slots = slotWritesOf(call)
    if (slots.length > 0)
      parts.push(`${slots.length} slot ${slots.length === 1 ? 'write' : 'writes'}`)
    if (fieldOf(call, 'tool.call.completed', 'endTurn') !== undefined) parts.push('ended the turn')
    return parts.join(' · ')
  }
  const parts: string[] = []
  if (call.durationMs !== undefined) parts.push(`durationMs ${formatExactMs(call.durationMs)}`)
  const batch = batchOf(call)
  if (batch !== undefined) {
    parts.push(
      `${batch.toolCallIds.indexOf(call.toolCallId) + 1} of ${batch.toolCallIds.length} at once`,
    )
  }
  parts.push(`${call.events.length} events`)
  return parts.join(' · ')
}

/** The slot writes a tool asked for, as its `tool.call.completed` records them. */
function slotWritesOf(call: Call): readonly unknown[] {
  const slots = fieldOf(call, 'tool.call.completed', 'slots')
  return Array.isArray(slots) ? slots : []
}

/**
 * What became of the slot writes a tool asked for: each `context.state.appended`
 * or `context.state.denied` the call caused. A run-scope write carries the
 * call's id. A conversation-scope write names the call's completion as its cause.
 */
function slotOutcomesOf(call: Call, events: readonly TimelineEvent[]): readonly TimelineEvent[] {
  const completed = call.events.find((event) => event.type === 'tool.call.completed')
  return events.filter(
    (event) =>
      (event.type === 'context.state.appended' || event.type === 'context.state.denied') &&
      (event.toolCallId === call.toolCallId ||
        (completed !== undefined && event.envelope.causedBy === completed.id)),
  )
}

/** The body of one section of a tool call. */
export function ToolSectionBody(props: {
  readonly section: ToolSection
  readonly conversationId: string
  readonly call: Call
  /** The events of the path on screen, where the call's slot writes landed. */
  readonly events: readonly TimelineEvent[]
  readonly hostRecords: readonly HostRecord[]
  /** The call's node in its run's report. Absent until the server has built one. */
  readonly node?: ToolCallNode | undefined
  readonly onInspect: (thing: Thing) => void
  readonly onOpenRecord: (id: string) => void
}) {
  const records = () =>
    props.hostRecords.filter((record) => record.toolCallId === props.call.toolCallId)
  const key = () => fieldOf(props.call, 'tool.call.started', 'idempotencyKey')
  const failure = () =>
    fields(
      props.call.events.find(
        (event) => event.type === 'tool.call.failed' || event.type === 'tool.call.denied',
      )?.payload,
    )
  const decidedBy = () => fieldOf(props.call, 'tool.call.authorized', 'decidedBy')
  const honors = () => fieldOf(props.call, 'tool.call.started', 'honorsIdempotencyKey')
  const expired = () => {
    const found = props.call.events.find((event) => event.type === 'tool.call.expired')
    return found === undefined ? undefined : fields(found.payload)
  }
  const endTurn = () => recordedPart(fieldOf(props.call, 'tool.call.completed', 'endTurn'))
  const fulfilledBy = () =>
    props.call.events.find(
      (event) => event.type === 'tool.call.completed' || event.type === 'tool.call.failed',
    )?.envelope.fulfilledBy
  const answeredBy = () => {
    const found =
      fieldOf(props.call, 'tool.call.completed', 'fulfilledBy') ??
      fieldOf(props.call, 'tool.call.failed', 'fulfilledBy')
    return typeof found === 'object' && found !== null ? found : undefined
  }
  const candidates = () => {
    const ids = fieldOf(props.call, 'tool.call.requested', 'candidateIds')
    return Array.isArray(ids) ? ids.map(String) : undefined
  }
  const writes = () => slotWritesOf(props.call)
  const outcomes = () => slotOutcomesOf(props.call, props.events)
  return (
    <Switch>
      <Match when={props.section === 'input'}>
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
          <Show when={typeof honors() === 'boolean'}>
            <Fact
              label="honorsIdempotencyKey"
              hint="Whether the tool promised that running it twice with one key changes things once."
            >
              {String(honors())}
            </Fact>
          </Show>
          <Show when={candidates()} keyed>
            {(ids) => (
              <Fact
                label="candidateIds"
                hint="The ids the model was offered, where the offer was built rather than fixed."
              >
                {ids.join(', ')}
              </Fact>
            )}
          </Show>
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
        </div>
      </Match>
      <Match when={props.section === 'output'}>
        <div class="tab-body">
          <Strip cells={stripOf(props.call, props.node)} />
          <Show when={props.call.problem} keyed>
            {(problem) => (
              <Callout kind="bad">
                <span class="mono">{props.call.status}</span>
                <Show when={typeof failure()['code'] === 'string'}>
                  <span class="mono"> · code {String(failure()['code'])}</span>
                </Show>
                <Show when={typeof failure()['retriable'] === 'boolean'}>
                  <span class="mono"> · retriable {String(failure()['retriable'])}</span>
                </Show>
                <span class="callout-detail">{problem}</span>
              </Callout>
            )}
          </Show>
          <Show when={typeof decidedBy() === 'string'}>
            <Fact label="decidedBy" hint="Who let the call run, from its tool.call.authorized.">
              {String(decidedBy())}
            </Fact>
          </Show>
          <Show when={expired()} keyed>
            {(found) => (
              <>
                <Fact label="timeoutMs" hint="How long the run would wait for an answer.">
                  {formatExactMs(Number(found['timeoutMs']))}
                </Fact>
                <Fact label="waitedMs" hint="How long it had waited when the call expired.">
                  {formatExactMs(Number(found['waitedMs']))}
                </Fact>
              </>
            )}
          </Show>
          <Show when={fulfilledBy()} keyed>
            {(actor) => (
              <Fact
                label="envelope.fulfilledBy"
                hint="Who answered the call, off the event's envelope."
              >
                {actor.kind} · {actor.principal}
              </Fact>
            )}
          </Show>
          <Show when={answeredBy()} keyed>
            {(found) => (
              <JsonView value={found} label="fulfilledBy · what produced the answer, as recorded" />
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
          <Show when={endTurn()} keyed>
            {(ending) => (
              <div class="req-group">
                <p class="mono req-group-title">
                  endTurn · the text the tool offered to end the turn with
                </p>
                <ExactParts parts={[ending]} />
              </div>
            )}
          </Show>
          <Show when={writes().length > 0 || outcomes().length > 0}>
            <div class="req-group">
              <p class="mono req-group-title">slots · the writes the tool asked for</p>
              <For each={writes()}>{(write) => <JsonView value={write} label="slots[]" />}</For>
              <For each={outcomes()}>
                {(event) => {
                  const payload = () => fields(event.payload)
                  return (
                    <p class="req-deviation mono">
                      <span
                        class={`mark ${event.type === 'context.state.denied' ? 'mark-bad' : 'mark-dev'}`}
                      >
                        {event.type === 'context.state.denied' ? 'denied' : 'written'}
                      </span>{' '}
                      op {String(payload()['op'])} · slot {String(payload()['slot'])} · scope{' '}
                      {String(payload()['scope'])} · initiator {String(payload()['initiator'])}
                      <Show when={typeof payload()['key'] === 'string'}>
                        {' '}
                        · key {String(payload()['key'])}
                      </Show>
                      <Show when={payload()['anchor'] !== undefined}>
                        {' '}
                        · anchor {JSON.stringify(payload()['anchor'])}
                      </Show>
                      <Show when={typeof payload()['reason'] === 'string'}>
                        {' '}
                        · reason {String(payload()['reason'])}
                      </Show>
                      <Show when={payload()['member'] !== undefined}>
                        <JsonView value={payload()['member']} label="member" />
                      </Show>
                    </p>
                  )
                }}
              </For>
            </div>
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
      <Match when={props.section === 'timing'}>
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
          <Show when={props.call.runId} keyed>
            {(runId) => (
              <CliFoot
                command={`whorl runs trace ${runId} --tool-call ${props.call.toolCallId} --conversation ${props.conversationId}`}
              />
            )}
          </Show>
        </div>
      </Match>
    </Switch>
  )
}
