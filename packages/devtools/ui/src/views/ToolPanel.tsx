/**
 * One tool call in the inspector's outline.
 *
 * `ToolBody` is what the row opens to: the arguments the model wrote and the
 * result it read, once each, and a line for anything that went wrong.
 * `ToolDetails` is the row under it that holds the rest: how the tool ran, who
 * allowed and answered it, its ids, the slot writes it asked for and its
 * events. Most readers want only the first, so the second stays shut.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { TimelineEvent } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { stepEventLines } from '../call.js'
import type { ChatToolCall, Thing } from '../chat.js'
import { recordedPart } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { Payload } from '../components/Payload.jsx'
import { describeEvent } from '../event-detail.js'
import { formatExactMs, formatInt, formatRollup } from '../format.js'
import { costGaps, type ToolCallNode } from '../run-report.js'
import { Callout, CliFoot, Fold } from './pieces.jsx'
import { Fact, PartFact } from './RunSections.jsx'

type Call = ChatToolCall<TimelineEvent>

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/** A field of the first of the call's events of one type. */
function fieldOf(call: Call, type: string, name: string): unknown {
  const event = call.events.find((each) => each.type === type)
  return fields(event?.payload)[name]
}

/** The batch the call ran in, as its `tool.call.started` states it. */
function batchOf(
  call: Call,
): { readonly toolCallIds: readonly string[]; readonly concurrency: number } | undefined {
  const batch = fields(fieldOf(call, 'tool.call.started', 'batch'))
  const ids = batch['toolCallIds']
  const concurrency = batch['concurrency']
  if (!Array.isArray(ids) || typeof concurrency !== 'number') return undefined
  const toolCallIds = ids.filter((id): id is string => typeof id === 'string')
  return toolCallIds.length > 1 ? { toolCallIds, concurrency } : undefined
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

/** The arguments and the result of a tool call, once each, and what went wrong with it. */
export function ToolBody(props: {
  readonly call: Call
  /** The events of the path on screen, where the call's slot writes landed. */
  readonly events: readonly TimelineEvent[]
}) {
  const failure = () =>
    fields(
      props.call.events.find(
        (event) => event.type === 'tool.call.failed' || event.type === 'tool.call.denied',
      )?.payload,
    )
  const ending = () => recordedPart(fieldOf(props.call, 'tool.call.completed', 'endTurn'))
  const refused = () =>
    slotOutcomesOf(props.call, props.events).filter(
      (event) => event.type === 'context.state.denied',
    ).length
  return (
    <div class="tab-body">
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
      <Show when={refused() > 0}>
        <Callout kind="warn">
          {refused() === 1
            ? 'One slot write this tool asked for was denied.'
            : `${refused()} slot writes this tool asked for were denied.`}{' '}
          The details below say why.
        </Callout>
      </Show>
      <Show
        when={props.call.arguments}
        keyed
        fallback={<p class="rail-hint">The record holds no arguments for this call.</p>}
      >
        {(asked) => <Payload parts={[asked]} label="arguments" />}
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
          <Payload
            parts={result.parts}
            label="result"
            hint={
              props.call.isError
                ? 'the text the model read, marked as an error'
                : 'the text the model read'
            }
          />
        )}
      </Show>
      <Show when={ending()} keyed>
        {(text) => <Payload parts={[text]} label="reply" hint="the tool ended the turn with it" />}
      </Show>
    </div>
  )
}

function yesNo(value: boolean): string {
  return value ? 'yes' : 'no'
}

/** The tool a call asked for, off its event. The call's id when the event is not on the path. */
function nameOf(toolCallId: string, events: readonly TimelineEvent[]): string {
  const asked = events.find(
    (event) => event.type === 'tool.call.requested' && event.toolCallId === toolCallId,
  )
  const name = fields(asked?.payload)['name']
  return typeof name === 'string' ? name : toolCallId
}

/** One titled group of a tool call's details. */
function Group(props: { readonly title: string; readonly children: JSX.Element }) {
  return (
    <div class="req-group">
      <p class="mono req-group-title">{props.title}</p>
      {props.children}
    </div>
  )
}

/** Everything else the record holds about a tool call. */
export function ToolDetails(props: {
  readonly conversationId: string
  readonly call: Call
  /** The events of the path on screen, where the call's slot writes landed. */
  readonly events: readonly TimelineEvent[]
  /** The call's node in its run's report. Absent until the server has built one. */
  readonly node?: ToolCallNode | undefined
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
}) {
  const started = (name: string) => fieldOf(props.call, 'tool.call.started', name)
  const decidedBy = () => fieldOf(props.call, 'tool.call.authorized', 'decidedBy')
  const expired = () => {
    const found = props.call.events.find((event) => event.type === 'tool.call.expired')
    return found === undefined ? undefined : fields(found.payload)
  }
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
    <div class="tab-body">
      <Show when={props.call.events.some((event) => event.type !== 'tool.call.requested')}>
        <Group title="how it ran">
          <Show when={props.call.durationMs !== undefined}>
            <Fact field="durationMs" hint="How long the tool ran, by its own measure.">
              {formatExactMs(props.call.durationMs)}
            </Fact>
          </Show>
          <Show
            when={props.node !== undefined && props.node.outsideMs > 0 ? props.node : undefined}
          >
            {(node) => (
              <Fact
                label="in outside calls"
                hint="Time the outside calls your code recorded cover, overlaps counted once."
              >
                {formatExactMs(node().outsideMs)}
              </Fact>
            )}
          </Show>
          <Show
            when={props.node?.ownMs !== undefined && props.node.ownMs !== props.call.durationMs}
          >
            <Fact
              label="in the tool itself"
              hint="The call's time less its outside calls and any run beneath it."
            >
              {formatExactMs(props.node?.ownMs)}
            </Fact>
          </Show>
          <Show when={props.node === undefined ? undefined : formatRollup(props.node.cost)} keyed>
            {(spent) => (
              <Fact
                label="cost"
                hint={
                  props.node === undefined || costGaps(props.node.cost).length === 0
                    ? 'The outside calls under this call and any run beneath it, added up.'
                    : `A floor, not the bill. Left out: ${costGaps(props.node.cost).join(', ')}.`
                }
              >
                {spent}
              </Fact>
            )}
          </Show>
          <Show when={typeof started('effectful') === 'boolean'}>
            <Fact field="effectful" hint="Whether the tool changes something outside the run.">
              {yesNo(started('effectful') === true)}
            </Fact>
          </Show>
          <Show when={props.call.status === 'completed'}>
            <Fact field="isError" hint="Whether the tool marked its answer as a failure.">
              {yesNo(props.call.isError)}
            </Fact>
          </Show>
          <Show when={expired()} keyed>
            {(found) => (
              <>
                <Fact field="timeoutMs" hint="How long the run would wait for an answer.">
                  {formatExactMs(Number(found['timeoutMs']))}
                </Fact>
                <Fact field="waitedMs" hint="How long it had waited when the call expired.">
                  {formatExactMs(Number(found['waitedMs']))}
                </Fact>
              </>
            )}
          </Show>
          <Show when={typeof decidedBy() === 'string'}>
            <Fact field="decidedBy" hint="Who let the call run, from its approval event.">
              {String(decidedBy())}
            </Fact>
          </Show>
          <Show when={fulfilledBy()} keyed>
            {(actor) => (
              <Fact label="answered by" hint="Who answered the call, as recorded.">
                {actor.kind} · {actor.principal}
              </Fact>
            )}
          </Show>
          <Show when={answeredBy()} keyed>
            {(found) => (
              <Fact field="fulfilledBy" hint="What produced the answer, as recorded.">
                {'kind' in found && Object.keys(found).length === 1
                  ? String(found.kind)
                  : JSON.stringify(found)}
              </Fact>
            )}
          </Show>
        </Group>
      </Show>
      <Show when={batchOf(props.call)} keyed>
        {(batch) => (
          <Group title={`ran beside other calls · at most ${batch.concurrency} at once`}>
            <p class="rail-hint">
              Call {batch.toolCallIds.indexOf(props.call.toolCallId) + 1} of{' '}
              {batch.toolCallIds.length}. Each one read the conversation from before they started,
              and their results were written in the order the model asked, once all had finished.
            </p>
            <div class="chat-links">
              <For each={batch.toolCallIds.filter((id) => id !== props.call.toolCallId)}>
                {(id) => (
                  <button
                    type="button"
                    class="link-button mono"
                    title={`Go to the call, ${id}`}
                    onClick={() => props.onInspect({ kind: 'tool', toolCallId: id })}
                  >
                    {nameOf(id, props.events)}
                  </button>
                )}
              </For>
            </div>
          </Group>
        )}
      </Show>
      <Show when={writes().length > 0 || outcomes().length > 0}>
        <Group title="slot writes the tool asked for">
          <For each={writes()}>{(write) => <JsonView value={write} label="asked to write" />}</For>
          <For each={outcomes()}>
            {(event) => {
              const payload = () => fields(event.payload)
              return (
                <p class="req-deviation mono">
                  <span
                    class={`mark ${event.type === 'context.state.denied' ? 'mark-bad' : 'mark-origin'}`}
                  >
                    {event.type === 'context.state.denied' ? 'denied' : 'written'}
                  </span>{' '}
                  {String(payload()['op'])} · slot {String(payload()['slot'])} · scope{' '}
                  {String(payload()['scope'])} · by {String(payload()['initiator'])}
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
                    <JsonView value={payload()['member']} label="value" />
                  </Show>
                </p>
              )
            }}
          </For>
        </Group>
      </Show>
      <Fold title="ids and hashes">
        <Fact field="toolCallId">{props.call.toolCallId}</Fact>
        <Show when={typeof started('idempotencyKey') === 'string'}>
          <Fact
            field="idempotencyKey"
            hint="The key the tool is handed so that running the call twice changes things once."
          >
            {String(started('idempotencyKey'))}
          </Fact>
        </Show>
        <Show when={typeof started('honorsIdempotencyKey') === 'boolean'}>
          <Fact
            field="honorsIdempotencyKey"
            hint="Whether the tool promised that running it twice with one key changes things once."
          >
            {yesNo(started('honorsIdempotencyKey') === true)}
          </Fact>
        </Show>
        <Show when={candidates()} keyed>
          {(ids) => (
            <Fact
              field="candidateIds"
              hint="The ids the model was offered, where the offer was built rather than fixed."
            >
              {ids.join(', ')}
            </Fact>
          )}
        </Show>
        <Show when={props.call.arguments} keyed>
          {(asked) => <PartFact part={asked} label="arguments" />}
        </Show>
        <For each={props.call.result?.parts}>
          {(part) => <PartFact part={part} label="result" />}
        </For>
      </Fold>
      <Fold title={`events · ${props.call.events.length}`}>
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
      </Fold>
      <div class="chat-links">
        <button
          type="button"
          class="link-button"
          onClick={() => props.onShowEvents({ kind: 'tool', toolCallId: props.call.toolCallId })}
        >
          show in Events
        </button>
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
      <Show when={props.call.runId} keyed>
        {(runId) => (
          <CliFoot
            command={`whorl runs trace ${runId} --tool-call ${props.call.toolCallId} --conversation ${props.conversationId}`}
          />
        )}
      </Show>
    </div>
  )
}
