/**
 * The rail: how things stood at the selected event.
 *
 * Six views over one selection — the context the model had, what had been
 * spent, what was still open, where the event sits, the event's own record,
 * and the whole run it belongs to. Each opens by default on whichever answers
 * the question that kind of event is usually clicked to ask; the pin holds one
 * open while the selection moves, which turns the arrow keys into a scrubber.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  CostReport,
  RunVerification,
  StepVerification,
  SuspendedCallView,
  TimelineEvent,
  TimelineRun,
} from '@rrharvey/whorl-devtools'
import type { ScoreRecord, Scope } from '../api.js'
import { IconPin, IconPinFilled } from '@tabler/icons-solidjs'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { isNotConfigured } from '../api.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { callPreview, ContentParts, nodePreview, partPreview } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { errorMessage } from '../components/Notice.jsx'
import { RecordedBody } from '../components/RecordedBody.jsx'
import { clockTime, eventFacts, eventOwner, stopPhrase } from '../event-detail.js'
import {
  callUpTo,
  contextUpTo,
  openUpTo,
  positionUpTo,
  spendUpTo,
  toolCallContextUpTo,
  toolDetail,
  type ModelCall,
  type Totals,
} from '../folds.js'
import { formatCost, formatMs, formatTokens } from '../format.js'
import { defaultView, RAIL_VIEWS, VIEW_SCOPE, type RailView } from '../rail-views.js'
import type { StreamItem } from '../stream.js'

export function EventDetail(props: {
  readonly scope: Scope
  readonly event: TimelineEvent
  /** Where the event sits among the path's events — every fold ends here. */
  readonly index: number
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  /** The view being held open across selections, if the reader pinned one. */
  readonly pinned: RailView | undefined
  /** The tab clicked by hand, which lasts only while this event is selected. */
  readonly showing: RailView | undefined
  readonly onShow: (view: RailView) => void
  readonly onPin: (view: RailView) => void
  /** Go back to letting the event decide which view opens. */
  readonly onUnpin: () => void
  /**
   * The run tab's context check, fetched by the workspace so it survives the
   * rail being rebuilt as the cursor moves. Undefined until the tab is opened.
   */
  readonly verification: RunVerification | undefined
  readonly verifyLoading: boolean
  readonly verifyError: unknown
  /**
   * What the run spent. Only the money is shown here — the tokens and timings
   * are the metrics tab's, counted up to the row rather than over the run.
   */
  readonly cost: CostReport | undefined
  readonly scores: readonly ScoreRecord[] | undefined
  /** What the run tab's selected run is waiting on, if it is suspended. */
  readonly suspended: SuspendedCallView | undefined
  readonly suspendedLoading: boolean
  /** Submits a result for a suspended call; answers the same typed outcome `resumeTurn` does. */
  readonly onResume: (
    runId: string,
    toolCallId: string,
    result: { readonly content: string; readonly isError?: boolean },
  ) => Promise<{ readonly ok: boolean; readonly code?: string; readonly message?: string }>
  /** Open the panel that replays this run under a changed prompt. */
  readonly onTry: (runId: string) => void
  /** Start a reply that branches from this event's node, instead of the head. */
  readonly onReplyHere: (nodeId: string) => void
}) {
  const view = (): RailView => props.showing ?? props.pinned ?? defaultView(props.event.type)

  const nodeById = createMemo(
    () => new Map(props.tree.nodes.map((node) => [node.nodeId, node] as const)),
  )
  const runById = createMemo(
    () => new Map(props.timeline.runs.map((run) => [String(run.runId), run] as const)),
  )
  const runLabel = (runId: string | undefined): string =>
    runId === undefined ? '' : `run ${runById().get(runId)?.sequence ?? runId}`

  // The run this event belongs to: its own, or — for a message a run appended —
  // the run whose work produced it. A message typed by a person has neither.
  const selectedRun = createMemo(() => {
    const runId = props.event.runId ?? props.event.causedByRunId
    return runId === undefined ? undefined : runById().get(String(runId))
  })

  const scope = createMemo(() => {
    const parts = [eventOwner(props.event, runById()), clockTime(props.event.ts)]
    if (props.event.durationMs !== undefined) parts.push(`took ${formatMs(props.event.durationMs)}`)
    return parts.join(' · ')
  })

  const context = createMemo(() => contextUpTo(props.events, props.index, props.tree.nodes))
  const toolCall = createMemo(() => toolCallContextUpTo(props.events, props.index))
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
    <section class="rail-section">
      <p class="detail-type mono">{props.event.type}</p>
      <p class="rail-hint mono">{scope()}</p>

      {/* Only a row that appended a message is somewhere a reply can branch
          from. `branch.created` also carries a `nodeId` — the node forked
          *from*, not one this row made — so it is checked by type, not just
          by whether `nodeId` is present. */}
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

      <div class="view-bar">
        <For each={RAIL_VIEWS}>
          {(name) => (
            <button
              type="button"
              class="view-tab"
              classList={{ on: view() === name }}
              onClick={() => props.onShow(name)}
            >
              {name}
            </button>
          )}
        </For>
        {/* Which tab opens follows the event, and clicking a tab overrides that
            for this event only. The pin is what carries one tab across the
            whole walk. */}
        <button
          type="button"
          class="view-auto"
          classList={{ on: props.pinned !== undefined }}
          title={
            props.pinned === undefined
              ? `pin the ${view()} tab, so it stays open as the selection moves`
              : `${props.pinned} tab pinned — click to let the event pick the tab again`
          }
          aria-label={props.pinned === undefined ? 'not pinned' : `${props.pinned} tab pinned`}
          aria-pressed={props.pinned !== undefined}
          onClick={() => (props.pinned === undefined ? props.onPin(view()) : props.onUnpin())}
        >
          <Show
            when={props.pinned !== undefined}
            fallback={<IconPin size={15} strokeWidth={1.6} />}
          >
            <IconPinFilled size={15} />
          </Show>
        </button>
      </div>
      <p class="view-scope micro-label">{VIEW_SCOPE[view()]}</p>

      <Switch>
        <Match when={view() === 'context'}>
          <Show
            when={toolCall()}
            fallback={
              <>
                <Show when={context().model}>
                  {(model) => (
                    <p class="rail-hint mono">
                      {model()} · {context().messages.length}{' '}
                      {context().messages.length === 1 ? 'message' : 'messages'}
                    </p>
                  )}
                </Show>
                <Show when={context().systemPrompt} keyed>
                  {(prompt) => (
                    <div class="ctx-msg">
                      <span class="ctx-role micro-label">system</span>
                      <p class="ctx-text">{prompt}</p>
                    </div>
                  )}
                </Show>
                <For
                  each={context().messages}
                  fallback={<p class="rail-hint">Nothing had been said yet.</p>}
                >
                  {(message) => (
                    <div
                      class="ctx-msg"
                      classList={{ head: message.nodeId === props.event.nodeId }}
                    >
                      <span class="ctx-role micro-label">{message.role}</span>
                      <div class="ctx-body">
                        <Show
                          when={
                            message.node.parts.length > 0 || message.node.toolCalls === undefined
                          }
                        >
                          <p class="ctx-text">{partPreview(message.node.parts)}</p>
                        </Show>
                        <For each={message.node.toolCalls}>
                          {(asked) => <p class="ctx-text mono">{callPreview(asked)}</p>}
                        </For>
                      </div>
                    </div>
                  )}
                </For>
              </>
            }
            keyed
          >
            {(sent) => (
              <>
                {/* A call outside the loop reads nothing from the conversation, so
                    the messages above it are not what the model saw. */}
                <p class="rail-hint mono">
                  {sent.model ?? 'a model'} ·{' '}
                  {sent.origin === 'call'
                    ? 'a call made outside any turn'
                    : "a tool's own model call"}
                  <Show when={sent.purpose} keyed>
                    {(purpose) => <> · for {purpose}</>}
                  </Show>
                </p>
                <p class="rail-hint">This call is not part of the conversation.</p>
                <Show
                  when={sent.request}
                  fallback={<p class="rail-hint">No request was recorded up to this event.</p>}
                  keyed
                >
                  {(body) => (
                    <>
                      <p class="rail-hint">
                        The request body handed to the log before the call was made:
                      </p>
                      <RecordedBody scope={props.scope} body={body} label="request" />
                    </>
                  )}
                </Show>
                <Show when={sent.response} keyed>
                  {(body) => (
                    <>
                      <p class="rail-hint">What the model answered, as the call handed it back:</p>
                      <RecordedBody scope={props.scope} body={body} label="response" />
                    </>
                  )}
                </Show>
              </>
            )}
          </Show>
        </Match>

        <Match when={view() === 'metrics'}>
          {/* The one call first, then everything counted up to it. A rollup
              cannot say how long the answer in hand took to start arriving. */}
          <Show when={call()} keyed>
            {(one) => (
              <>
                <p class="block-head micro-label">
                  {one.isSelected ? 'this call' : 'the call in this step'}
                  <Show when={one.model} keyed>
                    {(model) => <span class="block-note mono"> · {model}</span>}
                  </Show>
                  <Show when={one.failed}>
                    <span class="block-note bad"> · it broke</span>
                  </Show>
                </p>
                <For each={callRows(one)}>
                  {(row) => (
                    <div class="fact">
                      <span class="fact-label micro-label">{row.label}</span>
                      <span class="fact-value">{row.value}</span>
                    </div>
                  )}
                </For>
                <p class="block-head micro-label">counted up to here</p>
              </>
            )}
          </Show>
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
        </Match>

        <Match when={view() === 'open'}>
          <For
            each={open()}
            fallback={<p class="rail-hint">Nothing was left waiting at this point.</p>}
          >
            {(item) => (
              <div class="fact">
                <span class="fact-label micro-label">{item.kind}</span>
                <span class="fact-value">
                  {item.kind === 'run' ? runLabel(item.runId) : item.name} — waiting{' '}
                  {formatMs(item.waitingMs)}
                  <Show when={item.kind === 'tool call' && item.runId !== undefined}>
                    <span class="dim"> · {runLabel(item.runId)}</span>
                  </Show>
                </span>
              </div>
            )}
          </For>
        </Match>

        <Match when={view() === 'position'}>
          <div class="fact">
            <span class="fact-label micro-label">branch</span>
            <span class="fact-value">{position().branchReason ?? 'the original line'}</span>
          </div>
          <div class="fact">
            <span class="fact-label micro-label">messages by here</span>
            <span class="fact-value">
              {position().messagesSoFar} of {position().messagesOnPath} on this path
            </span>
          </div>
          <Show when={position().headNodeId} keyed>
            {(nodeId) => (
              <div class="fact">
                <span class="fact-label micro-label">the last word</span>
                <span class="fact-value">{describeNode(nodeById(), nodeId)}</span>
              </div>
            )}
          </Show>
          <div class="fact">
            <span class="fact-label micro-label">splits ahead</span>
            <span class="fact-value">
              {position().forksAhead === 0
                ? 'none — this path runs to the end'
                : position().forksAhead}
            </span>
          </div>
        </Match>

        <Match when={view() === 'details'}>
          <For
            each={eventFacts(props.event.type, props.event.payload, (id) =>
              describe(nodeById(), id),
            )}
          >
            {(fact) => (
              <div class="fact">
                <span class="fact-label micro-label">{fact.label}</span>
                <span class="fact-value">{fact.value}</span>
              </div>
            )}
          </For>
          <Show when={messageNode(props.event, nodeById())} keyed>
            {(node) => <ContentParts parts={node.parts} />}
          </Show>
          {/* The model read the result. The detail is what the tool kept for the
              log about how it got there, and it never reached the model. */}
          <Show when={toolDetail(props.event)} keyed>
            {(body) => (
              <>
                <p class="rail-hint">
                  The detail the tool kept beside its result. The model never read it:
                </p>
                <RecordedBody scope={props.scope} body={body} label="detail" />
              </>
            )}
          </Show>
          <JsonView value={props.event.payload} />
        </Match>

        <Match when={view() === 'run'}>
          <Show
            when={selectedRun()}
            keyed
            fallback={
              <p class="rail-hint">
                This event belongs to no run — nobody was working when it was recorded.
              </p>
            }
          >
            {(run) => (
              <>
                <p class="block-head micro-label">
                  run {run.sequence}
                  <span class="block-note mono"> · {String(run.runId)}</span>
                </p>
                <div class="fact">
                  <span class="fact-label micro-label">how it came out</span>
                  <span class="fact-value">
                    <Badge kind={outcomeKind(run.outcome)}>{run.outcome}</Badge>
                  </span>
                </div>
                <For each={runRows(run)}>
                  {(row) => (
                    <div class="fact">
                      <span class="fact-label micro-label">{row.label}</span>
                      <span class="fact-value">{row.value}</span>
                    </div>
                  )}
                </For>

                <Show when={props.suspendedLoading}>
                  <p class="rail-hint">Checking whether the run is waiting on anything…</p>
                </Show>
                <Show when={props.suspended} keyed>
                  {(waiting) => (
                    <ResumePanel
                      runId={String(run.runId)}
                      call={waiting}
                      onResume={props.onResume}
                    />
                  )}
                </Show>

                <p class="block-head micro-label">did the context check out</p>
                <Show
                  when={props.verifyError === undefined}
                  fallback={
                    <p class="rail-hint">
                      {isNotConfigured(props.verifyError)
                        ? 'No renderer on this server, so the context cannot be rebuilt to check.'
                        : `The check could not run: ${errorMessage(props.verifyError)}`}
                    </p>
                  }
                >
                  <Show
                    when={props.verification}
                    keyed
                    fallback={<p class="rail-hint">{props.verifyLoading ? 'Checking…' : ''}</p>}
                  >
                    {(report) => (
                      <>
                        <div class="fact">
                          <span class="fact-label micro-label">rebuilt</span>
                          <span class="fact-value">
                            <Badge kind={report.status === 'clean' ? 'ok' : 'error'}>
                              {report.status}
                            </Badge>
                          </span>
                        </div>
                        {/* The step the cursor stands on is called out, so a walk
                            down a run says which line each check belongs to.
                            Events the conversation recorded carry no step, and
                            then nothing is marked rather than the wrong thing. */}
                        <For each={report.steps}>
                          {(step) => (
                            <div
                              class="fact"
                              classList={{ 'fact-here': step.stepIndex === props.event.stepIndex }}
                            >
                              <span class="fact-label micro-label">step {step.stepIndex}</span>
                              <span class="fact-value" title={stepDetail(step)}>
                                <Badge kind={step.status}>{step.status}</Badge>
                              </span>
                            </div>
                          )}
                        </For>
                      </>
                    )}
                  </Show>
                </Show>

                {/* Only what the metrics tab cannot say. Everything else about
                    this run's spend it already counts, and better. */}
                <Show when={props.cost} keyed>
                  {(report) => (
                    <>
                      <p class="block-head micro-label">what it cost</p>
                      <div class="fact">
                        <span class="fact-label micro-label">money</span>
                        <span class="fact-value mono">{formatCost(report.totals.cost)}</span>
                      </div>
                      <Show when={report.totals.unpriced > 0}>
                        <div class="fact">
                          <span class="fact-label micro-label">calls with no price</span>
                          <span class="fact-value mono">{report.totals.unpriced}</span>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>

                <Show when={props.scores} keyed>
                  {(rows) => (
                    <>
                      <p class="block-head micro-label">how it scored</p>
                      <Show
                        when={rows.length > 0}
                        fallback={<p class="rail-hint">Nothing has scored this run.</p>}
                      >
                        <For each={rows}>
                          {(score) => (
                            <div class="fact">
                              <span class="fact-label micro-label mono">{score.scorerId}</span>
                              <span class="fact-value">
                                {score.outcome.state === 'scored'
                                  ? score.outcome.value
                                  : `${score.outcome.state} — ${score.outcome.message}`}
                              </span>
                            </div>
                          )}
                        </For>
                      </Show>
                    </>
                  )}
                </Show>

                <button
                  type="button"
                  class="try-open"
                  onClick={() => props.onTry(String(run.runId))}
                >
                  try this run again
                </button>
              </>
            )}
          </Show>
        </Match>
      </Switch>
    </section>
  )
}

/**
 * Answering a run's suspended call from the rail. The developer types what
 * the client-side tool would have returned — this is not a simulation mode,
 * it is what a client-side tool is, with the developer as the client.
 */
function ResumePanel(props: {
  readonly runId: string
  readonly call: SuspendedCallView
  readonly onResume: (
    runId: string,
    toolCallId: string,
    result: { readonly content: string; readonly isError?: boolean },
  ) => Promise<{ readonly ok: boolean; readonly code?: string; readonly message?: string }>
}) {
  const [content, setContent] = createSignal('')
  const [isError, setIsError] = createSignal(false)
  const [sending, setSending] = createSignal(false)
  const [trouble, setTrouble] = createSignal<string | undefined>()

  const submit = async (): Promise<void> => {
    const words = content().trim()
    if (words.length === 0 || sending()) return
    setSending(true)
    setTrouble(undefined)
    try {
      const outcome = await props.onResume(props.runId, props.call.toolCallId, {
        content: words,
        ...(isError() ? { isError: true } : {}),
      })
      if (outcome.ok) setContent('')
      else setTrouble(outcome.message ?? outcome.code ?? 'refused')
    } catch (error) {
      setTrouble(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <p class="block-head micro-label">waiting on a client-side call</p>
      <div class="fact">
        <span class="fact-label micro-label">tool</span>
        <span class="fact-value mono">{props.call.name}</span>
      </div>
      <div class="fact">
        <span class="fact-label micro-label">arguments</span>
        <span class="fact-value mono">{partPreview([props.call.arguments])}</span>
      </div>
      <form
        class="resume-form"
        onSubmit={(submitEvent) => {
          submitEvent.preventDefault()
          void submit()
        }}
      >
        <textarea
          class="composer-text"
          rows="2"
          placeholder="What the tool would have returned…"
          value={content()}
          onInput={(input) => setContent(input.currentTarget.value)}
        />
        <label class="resume-error-toggle">
          <input
            type="checkbox"
            checked={isError()}
            onChange={(toggle) => setIsError(toggle.currentTarget.checked)}
          />
          this is a refusal, not a result
        </label>
        <button type="submit" disabled={sending() || content().trim().length === 0}>
          {sending() ? 'Sending…' : 'Answer'}
        </button>
        <Show when={trouble()} keyed>
          {(words) => <p class="composer-trouble">{words}</p>}
        </Show>
      </form>
    </>
  )
}

/**
 * The run's own totals, counted over the whole run rather than up to the row in
 * hand. They come with the timeline, so reading them costs nothing.
 */
function runRows(run: TimelineRun): readonly { label: string; value: string }[] {
  const rows = [
    { label: 'steps', value: String(run.stepCount) },
    { label: 'model calls', value: String(run.modelCalls) },
  ]
  if (run.toolCalls > 0) rows.push({ label: 'tool calls', value: String(run.toolCalls) })
  const elapsed = runElapsed(run)
  if (elapsed !== undefined) rows.push({ label: 'wall clock', value: formatMs(elapsed) })
  if (run.parentRunId !== undefined) {
    // A compaction or a judge — work another run set going, not something the
    // conversation asked for directly.
    rows.push({ label: 'run inside', value: String(run.parentRunId) })
  }
  return rows
}

/** How long the run took end to end, where both ends were recorded. */
function runElapsed(run: TimelineRun): number | undefined {
  if (run.startedAt === undefined || run.endedAt === undefined) return undefined
  return run.endedAt - run.startedAt
}

/** What one step's check has to say, kept to the hover so the column stays short. */
function stepDetail(step: StepVerification): string {
  if (step.status === 'match') return `${step.bytes} bytes, ${step.how}`
  if (step.status === 'mismatch')
    return `recorded ${step.recordedHash} vs rebuilt ${step.rebuiltHash}`
  if (step.status === 'unavailable') return step.reason
  return `recorded v${step.recorded} vs this build's v${step.rebuilds}`
}

type Nodes = ReadonlyMap<string, ConversationTreeView['nodes'][number]>

/**
 * A row is left out when neither column has anything to say — a conversation
 * with no tools should not carry three empty tool rows, and a provider that
 * never reports when the first token arrived should not imply it was instant.
 */
const SPEND_ROWS: readonly {
  label: string
  read: (totals: Totals) => string
  has?: (totals: Totals) => boolean
}[] = [
  { label: 'tokens sent', read: (totals) => formatTokens(totals.inputTokens) },
  { label: 'tokens back', read: (totals) => formatTokens(totals.outputTokens) },
  {
    label: 'read from cache',
    read: (totals) => formatTokens(totals.cachedTokens),
    has: (totals) => totals.cachedTokens > 0,
  },
  { label: 'model calls', read: (totals) => String(totals.modelCalls) },
  { label: 'time in the model', read: (totals) => formatMs(totals.modelMs) },
  {
    label: 'slowest call',
    read: (totals) => formatMs(totals.slowestModelMs),
    has: (totals) => totals.modelCalls > 1,
  },
  {
    label: 'first token',
    read: (totals) => (totals.firstTokenMs === undefined ? '—' : formatMs(totals.firstTokenMs)),
    has: (totals) => totals.firstTokenMs !== undefined,
  },
  {
    label: 'tool calls',
    read: (totals) => String(totals.toolCalls),
    has: (totals) => totals.toolCalls > 0,
  },
  {
    label: 'time in tools',
    read: (totals) => formatMs(totals.toolMs),
    has: (totals) => totals.toolMs > 0,
  },
  {
    label: 'slowest tool',
    read: (totals) => formatMs(totals.slowestToolMs),
    has: (totals) => totals.toolCalls > 1,
  },
  { label: 'messages', read: (totals) => String(totals.messages) },
  { label: 'wall clock', read: (totals) => formatMs(totals.elapsedMs) },
]

/**
 * What one call has to say for itself. Time to the first token is the figure a
 * rollup cannot give: it says how long the reader waited before anything
 * appeared, as against how long the whole answer took.
 */
function callRows(call: ModelCall): readonly { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = []
  const add = (label: string, value: string | undefined): void => {
    if (value !== undefined) rows.push({ label, value })
  }
  add('took', call.tookMs === undefined ? undefined : formatMs(call.tookMs))
  add('first token', call.firstTokenMs === undefined ? undefined : formatMs(call.firstTokenMs))
  add('then streamed', call.streamedMs === undefined ? undefined : formatMs(call.streamedMs))
  add('tokens sent', call.inputTokens === undefined ? undefined : formatTokens(call.inputTokens))
  add('tokens back', call.outputTokens === undefined ? undefined : formatTokens(call.outputTokens))
  add(
    'read from cache',
    call.cachedTokens === undefined || call.cachedTokens === 0
      ? undefined
      : formatTokens(call.cachedTokens),
  )
  add('stopped because', call.stopReason === undefined ? undefined : stopPhrase(call.stopReason))
  add(
    'arrived in',
    call.pieces === undefined
      ? undefined
      : `${call.pieces} ${call.pieces === 1 ? 'piece' : 'pieces'}`,
  )
  return rows
}

/** True when either column has something to say on this row. */
function shows(
  row: { readonly has?: (totals: Totals) => boolean },
  spend: { readonly conversation: Totals; readonly run?: Totals },
): boolean {
  if (row.has === undefined) return true
  return row.has(spend.conversation) || (spend.run !== undefined && row.has(spend.run))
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

/** Which way was taken at the last split before this event. */
function branchReason(
  items: readonly StreamItem<TimelineEvent>[],
  event: TimelineEvent,
): string | undefined {
  let reason: string | undefined
  for (const item of items) {
    if (item.kind === 'event') {
      if (item.event === event) return reason
      continue
    }
    reason = item.options.find((option) => option.chosen)?.reason
  }
  return reason
}

/** How many splits are still to come on the path on screen. */
function forksAhead(items: readonly StreamItem<TimelineEvent>[], event: TimelineEvent): number {
  const at = items.findIndex((item) => item.kind === 'event' && item.event === event)
  if (at < 0) return 0
  return items.slice(at).filter((item) => item.kind === 'fork').length
}
