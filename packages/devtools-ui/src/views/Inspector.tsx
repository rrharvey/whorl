/**
 * The side panel for one thing picked in the chat: a message, a tool call, a
 * model call, a run, or the whole conversation.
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
  RunReport,
  TimelineEvent,
} from '@rrharvey/whorl-devtools'
import { createMemo, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import { callDetail } from '../call.js'
import { previousCall, textOf, type ChatItem, type ChatToolCall, type Thing } from '../chat.js'
import { ContentParts } from '../components/ContentParts.jsx'
import { branchReason, forksAhead } from '../detail-rows.js'
import { positionUpTo } from '../folds.js'
import {
  formatExactBytes,
  formatExactMs,
  formatRollup,
  formatShare,
  formatTokens,
} from '../format.js'
import { costGaps, findReport, findToolCall } from '../run-report.js'
import type { StreamItem } from '../stream.js'
import { buildTrace } from '../trace.js'
import { ConversationPanel } from './ConversationPanel.jsx'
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

/** One line of the run's time split, as the server measured it. */
interface TimeLine {
  readonly key: string
  readonly label: string
  readonly hint: string
  readonly ms: number
}

/** The part of a bucket the host's outside calls covered, as a sentence, or nothing. */
function outside(ms: number | undefined): string {
  return ms === undefined || ms === 0
    ? ''
    : ` ${formatExactMs(ms)} of it in the host's outside calls.`
}

/**
 * Where a run's wall clock went, from the server's split. Each millisecond
 * went to the innermost thing that held it, so the lines add up to the run's
 * elapsed time exactly. A line with nothing in it is left out.
 */
function timeLines(time: RunReport['time']): readonly TimeLine[] {
  const { buckets } = time
  const lines: TimeLine[] = [
    {
      key: 'before',
      label: 'before request',
      hint: 'Hooks, slot resolvers, step settings and assembly, before each request went out.',
      ms: buckets.beforeRequest.ms,
    },
    {
      key: 'model',
      label: 'model calls',
      hint: `Request sent to response recorded.${
        buckets.modelCalls.retryWaitMs > 0
          ? ` ${formatExactMs(buckets.modelCalls.retryWaitMs)} of it planned as waits between retries.`
          : ''
      }`,
      ms: buckets.modelCalls.ms,
    },
    {
      key: 'guardrail',
      label: 'reply checks',
      hint: 'The host checking each step’s final text.',
      ms: buckets.guardrail.ms,
    },
    {
      key: 'tools',
      label: 'tool calls',
      hint: `Handlers the host ran, less any run beneath them.${outside(buckets.tools.hostRecordMs)}`,
      ms: buckets.tools.ms,
    },
    {
      key: 'client',
      label: 'waiting on a client',
      hint: 'Paused on a client-side tool. This is not counted as active time.',
      ms: buckets.clientWait.ms,
    },
    {
      key: 'subruns',
      label: 'runs beneath',
      hint: 'Runs this run started, such as a compaction or a sub-agent.',
      ms: buckets.subRuns.ms,
    },
    {
      key: 'other',
      label: 'everything else',
      hint: 'Writing events, and any stretch no call covered.',
      ms: buckets.other.ms,
    },
  ]
  return lines.filter((line) => line.ms > 0)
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

        <Match when={props.thing.kind === 'conversation' && props.timeline.report} keyed>
          {(report) => (
            <ConversationPanel
              conversationId={props.conversationId}
              report={report}
              frame={props.frame}
              onInspect={props.onInspect}
            />
          )}
        </Match>

        <Match when={run()} keyed>
          {(found) => {
            const report = createMemo(() => findReport(props.timeline.reports, found.thing.runId))
            const trace = createMemo(() => {
              const built = report()
              return built === undefined ? undefined : buildTrace(built)
            })
            const deviations = createMemo(() => deviationsOf(props.events, found.thing.runId))
            const split = createMemo(() => {
              const built = report()
              return built === undefined ? [] : timeLines(built.time)
            })
            const elapsed = () => report()?.time.elapsedMs ?? 0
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
              const built = report()
              if (built === undefined) {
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
              const counted = trace()?.tokens
              if (counted !== undefined && counted.inputTokens + counted.outputTokens > 0) {
                cells.push(
                  {
                    label: 'request tokens',
                    value: formatTokens(
                      counted.inputTokens + counted.cacheReadTokens + counted.cacheWriteTokens,
                    ),
                    hint: 'inputTokens + cacheReadTokens + cacheWriteTokens, over the run, the runs beneath it and the model calls the host recorded.',
                  },
                  { label: 'outputTokens', value: formatTokens(counted.outputTokens) },
                )
              }
              const spent = formatRollup(built.cost)
              if (spent !== undefined) {
                const gaps = costGaps(built.cost)
                cells.push({
                  label: 'cost',
                  value: spent,
                  hint:
                    gaps.length === 0
                      ? "The whole run: its model calls, the host's records and every run beneath, priced by the server's price sheet."
                      : `A floor, not the bill. Left out: ${gaps.join(', ')}.`,
                  bad: !built.cost.complete,
                })
              }
              cells.push({
                label: 'elapsed',
                value: formatExactMs(built.time.elapsedMs),
                hint: "The run's first event to its last.",
              })
              if (built.time.activeMs !== built.time.elapsedMs) {
                cells.push({
                  label: 'active',
                  value: formatExactMs(built.time.activeMs),
                  hint: 'Elapsed time less the wait on a client-side tool.',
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
                <Show when={trace()} keyed>
                  {(built) => (
                    <Show when={built.rows.length > 0}>
                      <Section title="trace">
                        <RunTraceTable
                          trace={built}
                          selected={undefined}
                          onInspect={props.onInspect}
                          onOpenRecord={props.onOpenRecord}
                        />
                      </Section>
                    </Show>
                  )}
                </Show>
                <Show when={split().length > 0}>
                  <Section title="time">
                    <div class="phasebar" aria-hidden="true">
                      <For each={split()}>
                        {(part) => (
                          <span
                            class={`phase phase-bucket-${part.key}`}
                            style={{ 'flex-grow': String(Math.max(part.ms, 1)) }}
                            title={`${part.label} · ${formatExactMs(part.ms)}`}
                          />
                        )}
                      </For>
                    </div>
                    <table class="ptable">
                      <tbody>
                        <For each={split()}>
                          {(part) => (
                            <tr title={part.hint}>
                              <td>
                                <span class={`phase-dot phase-bucket-${part.key}`} />
                                {part.label}
                              </td>
                              <td class="num mono">{formatExactMs(part.ms)}</td>
                              <td class="num mono">{formatShare(part.ms, elapsed())}</td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                    <Show when={report()?.time.open === true}>
                      <p class="rail-hint">
                        The run has not ended. Its open calls are not timed against the clock yet.
                      </p>
                    </Show>
                  </Section>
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
                  report={report()}
                  hostRecordsState={props.timeline.hostRecords}
                  priceSheet={props.timeline.priceSheet}
                  answers={props.answers}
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
              node={findToolCall(props.timeline.reports, found.toolCallId)}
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
