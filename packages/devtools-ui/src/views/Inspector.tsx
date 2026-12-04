/**
 * The side panel for one thing picked in the chat: a message, a tool call, a
 * model call, or a run.
 *
 * A model call and a tool call each get a panel with tabs, in `CallPanel` and
 * `ToolPanel`. A run and a message have less to say, so each is one panel a
 * reader scrolls. Whichever is open, labels are the names of the recorded
 * fields and values are the recorded values.
 *
 * Every panel ends with the ways further in and back out: the run a call
 * belongs to, the model call that asked for a tool, and the thing's own rows
 * in the event stream.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  HostRecord,
  TimelineEvent,
} from '@rrharvey/whorl-devtools'
import { createMemo, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import { callDetail } from '../call.js'
import { previousCall, textOf, type ChatItem, type ChatToolCall, type Thing } from '../chat.js'
import { ContentParts } from '../components/ContentParts.jsx'
import { branchReason, forksAhead } from '../detail-rows.js'
import { positionUpTo, spendUpTo } from '../folds.js'
import {
  formatCost,
  formatExactBytes,
  formatExactMs,
  formatInt,
  formatShare,
  formatTokens,
} from '../format.js'
import type { StreamItem } from '../stream.js'
import { buildTrace, type RunTrace } from '../trace.js'
import { CallPanel, type CallTab } from './CallPanel.jsx'
import type { StepRef } from './DiffTab.jsx'
import {
  CliFoot,
  Exact,
  PanelHead,
  Recorded,
  Strip,
  type PanelFrame,
  type StripCell,
} from './pieces.jsx'
import {
  Fact,
  RunSections,
  runElapsed,
  Section,
  type OnResume,
  type RunAnswers,
} from './RunSections.jsx'
import { RunTraceTable } from './RunTrace.jsx'
import { ToolPanel, type ToolTab } from './ToolPanel.jsx'

/** Which tab each kind of panel has open. The workspace holds it, so it outlives the panel. */
export interface PanelTabs {
  readonly call: CallTab
  readonly tool: ToolTab
}

/** The row of links at the foot of a panel: further in, and back out. */
function Deeper(props: { readonly children: JSX.Element }) {
  return <div class="insp-sec insp-deeper">{props.children}</div>
}

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/** One thing assembly did in one step that the conversation tree does not imply. */
interface StepDeviation {
  readonly stepIndex: number | undefined
  readonly kind: string
  readonly rest: string
}

/** Every deviation the run's `context.assembled` events recorded, step by step. */
function deviationsOf(events: readonly TimelineEvent[], runId: string): readonly StepDeviation[] {
  const found: StepDeviation[] = []
  for (const event of events) {
    if (event.runId !== runId || event.type !== 'context.assembled') continue
    const recorded = fields(event.payload)['deviations']
    if (!Array.isArray(recorded)) continue
    for (const deviation of recorded) {
      const { kind, ...rest } = fields(deviation)
      found.push({
        stepIndex: event.stepIndex,
        kind: typeof kind === 'string' ? kind : 'unknown',
        rest: Object.keys(rest).length === 0 ? '' : JSON.stringify(rest),
      })
    }
  }
  return found
}

/** Where a run's wall clock went: inside model calls, inside tool calls, and the rest. */
function timeSplit(trace: RunTrace): readonly { label: string; hint: string; ms: number }[] {
  let model = 0
  let tool = 0
  for (const row of trace.rows) {
    if (row.kind === 'model') model += row.tookMs ?? 0
    else tool += row.tookMs ?? 0
  }
  const elapsed = trace.endTs - trace.startTs
  return [
    {
      label: 'model calls',
      hint: 'Request sent to response recorded, summed over the model calls.',
      ms: model,
    },
    { label: 'tool calls', hint: 'durationMs, summed over the tool calls.', ms: tool },
    {
      label: 'everything else',
      hint: "The run's elapsed time less the two rows above: assembly, writing events, and waiting on a client. Tool calls that ran side by side can make this read low.",
      ms: Math.max(0, elapsed - model - tool),
    },
  ]
}

/** What the run's priced calls cost, summed per usage field. */
function costByField(trace: RunTrace): readonly { field: string; tokens: number; cost: number }[] {
  const sums = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  for (const row of trace.rows) {
    if (row.cost?.state !== 'priced') continue
    sums.input += row.cost.breakdown.input
    sums.cacheRead += row.cost.breakdown.cacheRead ?? 0
    sums.cacheWrite += row.cost.breakdown.cacheWrite ?? 0
    sums.output += row.cost.breakdown.output
  }
  return [
    { field: 'inputTokens', tokens: trace.totals.inputTokens, cost: sums.input },
    { field: 'cacheReadTokens', tokens: trace.totals.cacheReadTokens, cost: sums.cacheRead },
    { field: 'cacheWriteTokens', tokens: trace.totals.cacheWriteTokens, cost: sums.cacheWrite },
    { field: 'outputTokens', tokens: trace.totals.outputTokens, cost: sums.output },
  ]
}

export function Inspector(props: {
  readonly conversationId: string
  readonly thing: Thing
  readonly chat: readonly ChatItem<TimelineEvent>[]
  /** The events of the path on screen. Every fold here runs over these. */
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly answers: RunAnswers
  readonly hostRecords: readonly HostRecord[]
  readonly tabs: PanelTabs
  readonly onCallTab: (tab: CallTab) => void
  readonly onToolTab: (tab: ToolTab) => void
  readonly frame: PanelFrame
  readonly onResume: OnResume
  readonly onTry: (runId: string) => void
  /** Start a reply that forks from this message. */
  readonly onReplyHere: (nodeId: string) => void
  readonly onInspect: (thing: Thing) => void
  /** Open the event stream on this thing's first row. */
  readonly onShowEvents: (thing: Thing) => void
  readonly onOpenRecord: (id: string) => void
}) {
  const runOf = (runId: string | undefined) =>
    runId === undefined ? undefined : props.timeline.runs.find((run) => String(run.runId) === runId)
  const runLabel = (runId: string | undefined): string =>
    runId === undefined ? '' : `run ${runOf(runId)?.sequence ?? runId}`

  const chatRun = (runId: string) => {
    for (const item of props.chat) {
      if (item.kind === 'run' && item.run.runId === runId) return item.run
    }
    return undefined
  }

  // Each of these narrows the selection to one kind and finds it on the path.
  // A thing that is no longer on the path, because another way was taken at a
  // fork, reads as undefined and the panel says so.
  const call = createMemo(() => {
    const thing = props.thing
    if (thing.kind !== 'call') return undefined
    return callDetail(props.events, thing.runId, thing.stepIndex, props.timeline.calls)
  })
  const previous = createMemo((): StepRef | undefined => {
    const thing = props.thing
    if (thing.kind !== 'call') return undefined
    const found = previousCall(props.chat, thing.runId, thing.stepIndex)
    return found === undefined
      ? undefined
      : { ...found, label: `${runLabel(found.runId)} · step ${found.stepIndex}` }
  })
  const run = createMemo(() => {
    const thing = props.thing
    if (thing.kind !== 'run') return undefined
    const recorded = runOf(thing.runId)
    return recorded === undefined ? undefined : { thing, recorded, chat: chatRun(thing.runId) }
  })
  const tool = createMemo((): ChatToolCall<TimelineEvent> | undefined => {
    const thing = props.thing
    if (thing.kind !== 'tool') return undefined
    for (const item of props.chat) {
      if (item.kind === 'tool' && item.call.toolCallId === thing.toolCallId) return item.call
    }
    return undefined
  })
  const message = createMemo(() => {
    const thing = props.thing
    if (thing.kind !== 'message') return undefined
    for (const item of props.chat) {
      if (item.kind === 'message' && item.node.nodeId === thing.nodeId) return item
    }
    return undefined
  })

  return (
    <section class="rail-section insp">
      <Switch
        fallback={
          <>
            <PanelHead kind={props.thing.kind} title="not on this path" frame={props.frame} />
            <p class="rail-hint">
              This is down a way the chat is not following. Pick that way at the fork to see it.
            </p>
          </>
        }
      >
        <Match when={call()} keyed>
          {(found) => (
            <CallPanel
              conversationId={props.conversationId}
              call={found}
              runLabel={runLabel(found.runId)}
              events={props.events}
              tree={props.tree}
              timeline={props.timeline}
              answers={props.answers}
              tab={props.tabs.call}
              onTab={props.onCallTab}
              previous={previous()}
              frame={props.frame}
              onInspect={props.onInspect}
              onShowEvents={props.onShowEvents}
            />
          )}
        </Match>

        <Match when={run()} keyed>
          {(found) => {
            const trace = createMemo(() =>
              buildTrace(props.events, found.thing.runId, props.timeline.calls),
            )
            const totals = () =>
              found.chat === undefined
                ? undefined
                : spendUpTo(props.events, found.chat.lastIndex).run
            const deviations = createMemo(() => deviationsOf(props.events, found.thing.runId))
            const split = createMemo(() => timeSplit(trace()))
            const elapsed = () => trace().endTs - trace().startTs
            const strip = (): readonly StripCell[] => {
              const cells: StripCell[] = [
                {
                  label: 'outcome',
                  value: found.recorded.outcome,
                  bad:
                    found.recorded.outcome === 'failed' || found.recorded.outcome === 'cancelled',
                },
                { label: 'steps', value: String(found.recorded.stepCount) },
                { label: 'model calls', value: String(found.recorded.modelCalls) },
                { label: 'tool calls', value: String(found.recorded.toolCalls) },
              ]
              const counted = totals()
              if (counted !== undefined && counted.modelCalls > 0) {
                cells.push(
                  {
                    label: 'request tokens',
                    value: formatTokens(
                      counted.inputTokens + counted.cachedTokens + counted.cacheWriteTokens,
                    ),
                    hint: 'inputTokens + cacheReadTokens + cacheWriteTokens, summed over the model calls.',
                  },
                  { label: 'outputTokens', value: formatTokens(counted.outputTokens) },
                )
              }
              if (found.recorded.metrics.modelCalls > 0) {
                cells.push({
                  label: 'cost',
                  value: formatCost(found.recorded.metrics.cost),
                  hint: "The run's own model calls, priced by the server's price sheet.",
                })
              }
              const wall = runElapsed(found.recorded)
              if (wall !== undefined) {
                cells.push({
                  label: 'elapsed',
                  value: formatExactMs(wall),
                  hint: "The run's first event to its last.",
                })
              }
              return cells
            }
            return (
              <>
                <PanelHead
                  kind="run"
                  title={`run ${found.recorded.sequence}`}
                  hint={[
                    String(found.recorded.runId),
                    found.recorded.parentRunId === undefined
                      ? ''
                      : `inside ${runLabel(String(found.recorded.parentRunId))}`,
                  ]
                    .filter((part) => part !== '')
                    .join(' · ')}
                  frame={props.frame}
                />
                <Strip cells={strip()} />
                <Show when={trace().rows.length > 0}>
                  <Section title="trace">
                    <RunTraceTable
                      trace={trace()}
                      selected={undefined}
                      onInspect={props.onInspect}
                    />
                  </Section>
                  <Section title="time">
                    <div class="phasebar" aria-hidden="true">
                      <For each={split()}>
                        {(part, at) => (
                          <span
                            class={`phase phase-split-${at()}`}
                            style={{ 'flex-grow': String(Math.max(part.ms, 1)) }}
                            title={`${part.label} · ${formatExactMs(part.ms)}`}
                          />
                        )}
                      </For>
                    </div>
                    <table class="ptable">
                      <tbody>
                        <For each={split()}>
                          {(part, at) => (
                            <tr title={part.hint}>
                              <td>
                                <span class={`phase-dot phase-split-${at()}`} />
                                {part.label}
                              </td>
                              <td class="num mono">{formatExactMs(part.ms)}</td>
                              <td class="num mono">{formatShare(part.ms, elapsed())}</td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </Section>
                </Show>
                <Show when={trace().totals.cost} keyed>
                  {(cost) => (
                    <Section title="cost by usage field">
                      <table class="ptable">
                        <thead>
                          <tr>
                            <th>usage.normalized</th>
                            <th class="num">tokens</th>
                            <th class="num">cost · {cost.currency}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={costByField(trace())}>
                            {(line) => (
                              <tr>
                                <td class="mono">{line.field}</td>
                                <td class="num mono">{formatInt(line.tokens)}</td>
                                <td class="num mono">{line.cost.toFixed(6)}</td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                        <tfoot>
                          <tr>
                            <td>total</td>
                            <td />
                            <td class="num mono">{cost.amount.toFixed(6)}</td>
                          </tr>
                        </tfoot>
                      </table>
                      <Show when={props.timeline.priceSheet} keyed>
                        {(sheet) => <Fact label="priceSheetVersion">{sheet.version}</Fact>}
                      </Show>
                    </Section>
                  )}
                </Show>
                <Section title="deviations">
                  <Show
                    when={deviations().length > 0}
                    fallback={
                      <p class="rail-hint">
                        None. Assembly did nothing in this run that the conversation tree does not
                        imply.
                      </p>
                    }
                  >
                    <For each={deviations()}>
                      {(deviation) => (
                        <p class="req-deviation mono">
                          <Show when={deviation.stepIndex !== undefined}>
                            <button
                              type="button"
                              class="link-button mono"
                              onClick={() =>
                                props.onInspect({
                                  kind: 'call',
                                  runId: found.thing.runId,
                                  stepIndex: deviation.stepIndex ?? 0,
                                })
                              }
                            >
                              step {deviation.stepIndex}
                            </button>{' '}
                          </Show>
                          <span class="mark mark-dev">{deviation.kind}</span> {deviation.rest}
                        </p>
                      )}
                    </For>
                  </Show>
                </Section>
                <RunSections
                  run={found.recorded}
                  answers={props.answers}
                  hostRecords={props.hostRecords}
                  onResume={props.onResume}
                  onTry={props.onTry}
                />
                <CliFoot
                  command={`whorl runs trace ${found.thing.runId} --conversation ${props.conversationId}`}
                />
                <Deeper>
                  <button
                    type="button"
                    class="link-button"
                    onClick={() => props.onShowEvents(found.thing)}
                  >
                    show events
                  </button>
                </Deeper>
              </>
            )
          }}
        </Match>

        <Match when={tool()} keyed>
          {(found) => (
            <ToolPanel
              conversationId={props.conversationId}
              call={found}
              runLabel={runLabel(found.runId)}
              hostRecords={props.hostRecords}
              tab={props.tabs.tool}
              onTab={props.onToolTab}
              frame={props.frame}
              onInspect={props.onInspect}
              onShowEvents={props.onShowEvents}
              onOpenRecord={props.onOpenRecord}
            />
          )}
        </Match>

        <Match when={message()} keyed>
          {(found) => {
            const event = () => props.events[found.index]
            const position = () => {
              const at = event()
              return positionUpTo(
                props.events,
                found.index,
                props.tree.nodes,
                at === undefined ? undefined : branchReason(props.items, at),
                at === undefined ? 0 : forksAhead(props.items, at),
              )
            }
            const bytes = () => found.node.parts.reduce((sum, part) => sum + part.bytes, 0)
            return (
              <>
                <PanelHead
                  kind="message"
                  title={found.node.role}
                  hint={[
                    runLabel(found.runId),
                    found.stepIndex === undefined ? '' : `step ${found.stepIndex}`,
                  ]
                    .filter((part) => part !== '')
                    .join(' · ')}
                  frame={props.frame}
                />
                <Section title="message.appended">
                  <Fact label="nodeId">{found.node.nodeId}</Fact>
                  <Show when={found.node.parentNodeId} keyed>
                    {(parent) => (
                      <Fact label="parentNodeId" hint="The message this one follows.">
                        <button
                          type="button"
                          class="link-button mono"
                          onClick={() => props.onInspect({ kind: 'message', nodeId: parent })}
                        >
                          {parent}
                        </button>
                      </Fact>
                    )}
                  </Show>
                  <Fact label="role">{found.node.role}</Fact>
                  <Show when={found.node.ts !== undefined}>
                    <Fact label="ts">{new Date(found.node.ts ?? 0).toISOString()}</Fact>
                  </Show>
                  <Show when={found.node.interrupted}>
                    <Fact label="interrupted" hint="The message was cut off part-way.">
                      true
                    </Fact>
                  </Show>
                  <Fact label="bytes" hint="The size of the message's parts, summed.">
                    {formatExactBytes(bytes())}
                  </Fact>
                </Section>
                <Section title="text, exactly as recorded">
                  <Show
                    when={found.node.parts.length > 0}
                    fallback={<p class="rail-hint">The message has no content parts.</p>}
                  >
                    <Show
                      when={textOf(found.node)}
                      keyed
                      fallback={<ContentParts parts={found.node.parts} />}
                    >
                      {(words) => <Exact text={words} />}
                    </Show>
                  </Show>
                  <For each={found.node.toolCalls}>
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
                </Section>
                <Section title="position on this path">
                  <Fact label="branch" hint="Why the branch this message sits on was cut.">
                    {position().branchReason ?? 'the original line'}
                  </Fact>
                  <Fact label="message">
                    {position().messagesSoFar} of {position().messagesOnPath}
                  </Fact>
                  <Fact
                    label="forks ahead"
                    hint="Places further down this path where the conversation splits."
                  >
                    {position().forksAhead}
                  </Fact>
                </Section>
                <Deeper>
                  <button
                    type="button"
                    class="ghost-button reply-here"
                    onClick={() => props.onReplyHere(found.node.nodeId)}
                  >
                    reply here
                  </button>
                  <Show when={found.runId !== undefined && found.stepIndex !== undefined}>
                    <button
                      type="button"
                      class="link-button"
                      onClick={() =>
                        props.onInspect({
                          kind: 'call',
                          runId: found.runId ?? '',
                          stepIndex: found.stepIndex ?? 0,
                        })
                      }
                    >
                      the model call that wrote it
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="link-button"
                    onClick={() =>
                      props.onShowEvents({ kind: 'message', nodeId: found.node.nodeId })
                    }
                  >
                    show events
                  </button>
                </Deeper>
              </>
            )
          }}
        </Match>
      </Switch>
    </section>
  )
}
