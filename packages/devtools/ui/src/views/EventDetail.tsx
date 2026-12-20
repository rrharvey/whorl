/**
 * The side panel for one event in the stream, the deepest level of detail.
 *
 * It has three sections. The first is the event alone, as it was recorded. The
 * second is how things stood as of that event: what had been spent, what was
 * still waiting, and where the event sits on the path. The third leads back up
 * to the tool call, the model call and the run the event belongs to.
 *
 * Only this panel counts "as of this event". The panels for a run or a model
 * call count the whole of that thing.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createMemo, For, Show } from 'solid-js'
import type { Thing } from '../chat.js'
import { ContentParts, nodePreview } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { branchReason, callRows, forksAhead, shows, SPEND_ROWS } from '../detail-rows.js'
import { clockTime, eventFacts, eventOwner } from '../event-detail.js'
import { callUpTo, openUpTo, positionUpTo, spendUpTo, type Totals } from '../folds.js'
import { formatMs } from '../format.js'
import type { StreamItem } from '../stream.js'
import { Fact, Section } from './RunSections.jsx'

type Nodes = ReadonlyMap<string, ConversationTreeView['nodes'][number]>

export function EventDetail(props: {
  readonly event: TimelineEvent
  /** Where the event sits among the path's events. Every count ends here. */
  readonly index: number
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  /** Start a reply that forks from this event's message. */
  readonly onReplyHere: (nodeId: string) => void
  /** Open the panel for the thing this event belongs to. */
  readonly onInspect: (thing: Thing) => void
}) {
  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )
  const runLabel = (runId: string | undefined): string =>
    runId === undefined ? '' : `run ${runById().get(runId)?.sequence ?? runId}`

  // The run this event belongs to: its own, or the run whose work produced it
  // when the event is a message a run appended. A message typed by a person
  // has neither.
  const runId = createMemo((): string | undefined => {
    const found = props.event.runId ?? props.event.causedByRunId
    return found === undefined ? undefined : String(found)
  })

  const scope = createMemo(() => {
    const parts = [eventOwner(props.event, runById()), clockTime(props.event.ts)]
    if (props.event.durationMs !== undefined) parts.push(`took ${formatMs(props.event.durationMs)}`)
    return parts.join(' · ')
  })

  const spend = createMemo(() => spendUpTo(props.events, props.index))
  const call = createMemo(() => callUpTo(props.events, props.index))
  const open = createMemo(() => openUpTo(props.events, props.index))
  const position = createMemo(() =>
    positionUpTo(
      props.events,
      props.index,
      props.tree.nodes,
      branchReason(props.items, props.event),
      forksAhead(props.items, props.event),
    ),
  )

  return (
    <section class="rail-section insp">
      <header class="insp-head">
        <div class="insp-title">
          <p class="micro-label">event</p>
          <p class="detail-type mono">{props.event.type}</p>
          <p class="rail-hint mono">{scope()}</p>
        </div>
      </header>

      <Section title="this event">
        <For
          each={eventFacts(props.event.type, props.event.payload, (id) => describe(nodeById(), id))}
        >
          {(fact) => (
            <Fact label={fact.label} hint={fact.hint}>
              {fact.value}
            </Fact>
          )}
        </For>
        <Show when={messageNode(props.event, nodeById())} keyed>
          {(node) => <ContentParts parts={node.parts} />}
        </Show>
        <JsonView value={props.event.payload} />
        <JsonView value={{ id: props.event.id, ...props.event.envelope }} label="envelope" />
        {/* Only a row that appended a message is somewhere a reply can fork
            from. `branch.created` also carries a `nodeId`, but that is the
            node forked from and no message of its own, so the type is checked
            as well. */}
        <Show when={props.event.type === 'message.appended' ? props.event.nodeId : undefined} keyed>
          {(nodeId) => (
            <button
              type="button"
              class="ghost-button reply-here"
              onClick={() => props.onReplyHere(nodeId)}
            >
              reply here
            </button>
          )}
        </Show>
      </Section>

      <Section title="as of this event">
        {/* The one call first, then everything counted up to it. A total
            cannot say how long the answer in hand took to start arriving. */}
        <Show when={call()} keyed>
          {(one) => (
            <>
              <p class="block-head micro-label">
                {one.isSelected ? 'this call' : 'the call in this step'}
                <Show when={one.failed}>
                  <span class="block-note bad"> · it broke</span>
                </Show>
              </p>
              <For each={callRows(one)}>
                {(row) => (
                  <Fact label={row.label} hint={row.hint}>
                    {row.value}
                  </Fact>
                )}
              </For>
            </>
          )}
        </Show>

        <p class="block-head micro-label">counted up to here</p>
        <table class="spend">
          <thead>
            <tr>
              <th />
              <th class="micro-label">{runLabel(spend().runId) || 'this run'} so far</th>
              <th class="micro-label">this path so far</th>
            </tr>
          </thead>
          <tbody>
            <For each={SPEND_ROWS.filter((row) => shows(row, spend()))}>
              {(row) => (
                <tr>
                  <td>{row.label}</td>
                  <td class="mono">{runCell(spend().run, row)}</td>
                  <td class="mono">{row.read(spend().conversation)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>

        <p class="block-head micro-label">started before here, not finished by it</p>
        <For
          each={open()}
          fallback={<p class="rail-hint">Nothing was left waiting at this point.</p>}
        >
          {(item) => (
            <Fact label={item.kind}>
              {item.kind === 'run' ? runLabel(item.runId) : item.name} — waiting{' '}
              {formatMs(item.waitingMs)}
              <Show when={item.kind === 'tool call' && item.runId !== undefined}>
                <span class="dim"> · {runLabel(item.runId)}</span>
              </Show>
            </Fact>
          )}
        </For>

        <p class="block-head micro-label">where this sits on the path</p>
        <Fact label="branch">{position().branchReason ?? 'the original line'}</Fact>
        <Fact label="messages by here">
          {position().messagesSoFar} of {position().messagesOnPath} on this path
        </Fact>
        <Show when={position().headNodeId} keyed>
          {(nodeId) => <Fact label="the last word">{describeNode(nodeById(), nodeId)}</Fact>}
        </Show>
        <Fact label="splits ahead">
          {position().forksAhead === 0 ? 'none — this path runs to the end' : position().forksAhead}
        </Fact>
      </Section>

      <Show when={runId()} keyed>
        {(id) => (
          <div class="insp-sec insp-deeper">
            <Show when={props.event.toolCallId} keyed>
              {(toolCallId) => (
                <button
                  type="button"
                  class="link-button"
                  onClick={() => props.onInspect({ kind: 'tool', toolCallId })}
                >
                  the tool call
                </button>
              )}
            </Show>
            <Show when={props.event.runId !== undefined && props.event.stepIndex !== undefined}>
              <button
                type="button"
                class="link-button"
                onClick={() =>
                  props.onInspect({
                    kind: 'call',
                    runId: id,
                    stepIndex: props.event.stepIndex ?? 0,
                  })
                }
              >
                the model call and what it saw
              </button>
            </Show>
            <button
              type="button"
              class="link-button"
              onClick={() => props.onInspect({ kind: 'run', runId: id })}
            >
              {runLabel(id)}
            </button>
          </div>
        )}
      </Show>
    </section>
  )
}

/** An em dash where the selected event belongs to no run, so there is no half. */
function runCell(
  totals: Totals | undefined,
  row: { readonly read: (totals: Totals) => string },
): string {
  return totals === undefined ? '—' : row.read(totals)
}

/** A message the payload names, read back as who said it and what they said. */
function describe(nodes: Nodes, nodeId: string): string | undefined {
  const node = nodes.get(nodeId)
  return node === undefined ? undefined : `${node.role} · ${nodePreview(node)}`
}

function describeNode(nodes: Nodes, nodeId: string): string {
  return describe(nodes, nodeId) ?? nodeId
}

/** The node a `message.appended` created, so its body can be shown in full. */
function messageNode(
  event: TimelineEvent,
  nodes: Nodes,
): ConversationTreeView['nodes'][number] | undefined {
  return event.type === 'message.appended' && event.nodeId !== undefined
    ? nodes.get(event.nodeId)
    : undefined
}
