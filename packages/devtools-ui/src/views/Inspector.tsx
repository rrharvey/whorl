/**
 * The side panel for one thing picked in the chat: a message, a tool call, a
 * model call, or a run.
 *
 * Each kind of thing gets the sections that apply to it and no others. A model
 * call shows what the model was sent. A run shows how it came out and what it
 * cost. Nothing here is a tab, so a reader scrolls one panel and never has to
 * guess where an answer is kept.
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
  SlotMemberView,
  StepRequest,
  StepSlots,
  TimelineEvent,
} from '@rrharvey/whorl-devtools'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import { asJson, textOf, type ChatItem, type ChatToolCall, type Thing } from '../chat.js'
import { isNotConfigured } from '../api.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { CopyButton } from '../components/CopyButton.jsx'
import { errorMessage } from '../components/Notice.jsx'
import { callPreview, ContentParts, nodePreview, partPreview } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { branchReason, callRows, forksAhead } from '../detail-rows.js'
import { clockTime } from '../event-detail.js'
import { callUpTo, contextUpTo, positionUpTo, spendUpTo, type Context } from '../folds.js'
import { formatBytes, formatCost, formatMs } from '../format.js'
import type { StreamItem } from '../stream.js'
import { Fact, RunSections, Section, type OnResume, type RunAnswers } from './RunSections.jsx'

type Node = ConversationTreeView['nodes'][number]

/** A tool call's arguments or result: a tree when it is JSON, the parts as recorded otherwise. */
export function Recorded(props: {
  readonly parts: Node['parts']
  readonly label: string
}): JSX.Element {
  const json = createMemo(() => {
    const [only] = props.parts
    if (props.parts.length !== 1 || only === undefined || only.kind !== 'inline') return undefined
    return asJson(only.text)
  })
  return (
    <Show
      when={json() !== undefined}
      fallback={
        <>
          <p class="micro-label">{props.label}</p>
          <ContentParts parts={props.parts} />
        </>
      }
    >
      <JsonView value={json()} label={props.label} />
    </Show>
  )
}

/** One line for a host record: what it was, how it came out and what it cost. */
export function HostRecordLine(props: {
  readonly record: HostRecord
  readonly onOpen: (id: string) => void
}) {
  return (
    <button type="button" class="host-line" onClick={() => props.onOpen(props.record.id)}>
      <span class="mono host-line-kind">{props.record.kind}</span>
      <span class="host-line-label">{props.record.label}</span>
      <Show when={props.record.outcome} keyed>
        {(outcome) => (
          <Badge kind={outcome === 'running' ? 'muted' : outcomeKind(outcome)}>{outcome}</Badge>
        )}
      </Show>
      <Show when={props.record.costUsd !== undefined}>
        <span class="mono dim">
          {formatCost({ currency: 'USD', amount: props.record.costUsd ?? 0 })}
        </span>
      </Show>
    </button>
  )
}

/** What a slot member's pin says it is: the thing a `ref` points at, or that the value is on the record. */
function memberPin(view: SlotMemberView): string {
  if (view.member.kind === 'value') return 'value on the record'
  return `ref ${view.member.ref} @ ${shortVersion(view.member.versionId)}`
}

/** A long version id, such as a content hash, cut to something a reader can scan. */
function shortVersion(versionId: string): string {
  return versionId.length > 20 ? `${versionId.slice(0, 20)}…` : versionId
}

/**
 * One slot member as the model was shown it. The text sits where a message's
 * would, and a line under it says how the text was found, because a `ref`
 * member's text is read again from its source and the source may have moved.
 */
function SlotMember(props: { readonly slot: string; readonly view: SlotMemberView }) {
  const shown = () => props.view.shown
  return (
    <div class="ctx-msg">
      <span class="ctx-role micro-label">slot</span>
      <div class="ctx-body">
        <p class="ctx-text mono">
          {props.slot}
          <Show when={props.view.key}>{(key) => ` · ${key()}`}</Show>
        </p>
        <Show
          when={shown().status !== 'unavailable' ? shown() : undefined}
          keyed
          fallback={<p class="rail-hint">{unavailableReason(shown())}</p>}
        >
          {(found) => (
            <>
              <Show when={found.status === 'drifted'}>
                <p class="rail-hint">
                  <Badge kind="unavailable">changed</Badge> The source has changed since this step.
                  This is what it says now, not what the model saw.
                </p>
              </Show>
              <p class="ctx-text ctx-prompt">{'text' in found ? found.text : ''}</p>
            </>
          )}
        </Show>
        <p class="rail-hint mono">{memberPin(props.view)}</p>
      </div>
    </div>
  )
}

function unavailableReason(shown: SlotMemberView['shown']): string {
  return shown.status === 'unavailable' ? `Text not shown: ${shown.reason}.` : ''
}

/** Every member of every slot one step showed the model, in the order they went out. */
function SlotBlock(props: { readonly step: Extract<StepSlots, { slots: unknown }> }) {
  return (
    <For each={props.step.slots}>
      {(slot) => (
        <For each={slot.members}>{(view) => <SlotMember slot={slot.slot} view={view} />}</For>
      )}
    </For>
  )
}

/** How many slot members a step showed, for the line over the context. */
function slotMemberCount(step: StepSlots | undefined): number {
  if (step === undefined || !('slots' in step)) return 0
  return step.slots.reduce((sum, slot) => sum + slot.members.length, 0)
}

/** The system prompt, the tools offered, the slots and the messages, as one model call was sent them. */
function WhatTheModelSaw(props: {
  readonly context: Context
  /** This step's slots. Undefined while they load, when the step had none, or when the ask failed. */
  readonly slots: StepSlots | undefined
  /** This step's rebuilt request, whose system section is what the model was sent. */
  readonly request: StepRequest | undefined
}) {
  // The record keeps only the prompt the agent configured. The date line and
  // the notice on reading slot content are added when the request is built, so
  // only a rebuild whose hash matches can show the system section as sent.
  const sentSystem = () => {
    const request = props.request
    return request?.status === 'match' ? request.system : undefined
  }
  const shown = () => {
    const step = props.slots
    return step !== undefined && 'slots' in step ? step : undefined
  }
  const before = () => (shown()?.position === 'before' ? shown() : undefined)
  const after = () => (shown()?.position === 'after' ? shown() : undefined)
  return (
    <>
      <p class="rail-hint mono">
        {props.context.messages.length}{' '}
        {props.context.messages.length === 1 ? 'message' : 'messages'}
        <Show when={props.context.tools} keyed>
          {(tools) => ` · ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'} offered`}
        </Show>
        <Show when={slotMemberCount(props.slots) > 0}>
          {` · ${slotMemberCount(props.slots)} slot ${slotMemberCount(props.slots) === 1 ? 'member' : 'members'}`}
        </Show>
      </p>
      <Show
        when={props.slots !== undefined && 'unavailable' in props.slots ? props.slots : undefined}
        keyed
      >
        {(step) => (
          <p class="rail-hint">Slots not shown: {'unavailable' in step ? step.unavailable : ''}.</p>
        )}
      </Show>
      <Show
        when={sentSystem()}
        keyed
        fallback={
          <Show when={props.context.systemPrompt} keyed>
            {(prompt) => (
              <details class="ctx-fold">
                <summary class="micro-label">system prompt · as configured</summary>
                <p class="rail-hint">
                  The request has not been rebuilt, so this is the prompt alone. A date line or the
                  notice on reading slot content would follow it.
                </p>
                <p class="ctx-text ctx-prompt">{prompt}</p>
              </details>
            )}
          </Show>
        }
      >
        {(parts) => (
          <Show when={parts.length > 0}>
            <details class="ctx-fold">
              <summary class="micro-label">system prompt</summary>
              <For each={parts}>{(part) => <p class="ctx-text ctx-prompt">{part}</p>}</For>
            </details>
          </Show>
        )}
      </Show>
      <Show when={(props.context.tools?.length ?? 0) > 0}>
        <details class="ctx-fold">
          <summary class="micro-label">tools offered</summary>
          <For each={props.context.tools}>
            {(tool) => (
              <div class="ctx-msg">
                <span class="ctx-role micro-label">tool</span>
                <div class="ctx-body">
                  <p class="ctx-text mono">{tool.name}</p>
                  <Show when={tool.description}>
                    <p class="ctx-text">{tool.description}</p>
                  </Show>
                  <details class="ctx-schema">
                    <summary class="micro-label">input schema</summary>
                    <JsonView value={tool.inputSchema} label="input schema" />
                  </details>
                </div>
              </div>
            )}
          </For>
        </details>
      </Show>
      <Show when={before()} keyed>
        {(step) => <SlotBlock step={step} />}
      </Show>
      <For
        each={props.context.messages}
        fallback={<p class="rail-hint">Nothing had been said yet.</p>}
      >
        {(message) => (
          <div class="ctx-msg">
            <span class="ctx-role micro-label">{message.role}</span>
            <div class="ctx-body">
              <Show when={message.node.parts.length > 0 || message.node.toolCalls === undefined}>
                <p class="ctx-text">{partPreview(message.node.parts)}</p>
              </Show>
              <For each={message.node.toolCalls}>
                {(asked) => <p class="ctx-text mono">{callPreview(asked)}</p>}
              </For>
            </div>
          </div>
        )}
      </For>
      <Show when={after()} keyed>
        {(step) => <SlotBlock step={step} />}
      </Show>
    </>
  )
}

/** A request body as JSON laid out to read, or as it stands when it is not JSON. */
function readable(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), undefined, 2)
  } catch {
    return body
  }
}

/**
 * The request one model call sent, rebuilt from the record. The record keeps
 * only the request's hash, so the badge says whether the rebuild has that
 * hash. When it does, these are the bytes the provider received, in the
 * provider's own shape.
 */
function RequestAsSent(props: {
  readonly request: StepRequest | undefined
  readonly loading: boolean
  readonly error: unknown
}) {
  const [exact, setExact] = createSignal(false)
  const body = () => {
    const request = props.request
    return request !== undefined && 'body' in request ? request.body : undefined
  }
  return (
    <Show
      when={props.request}
      keyed
      fallback={
        <p class="rail-hint">
          {props.loading
            ? 'Rebuilding…'
            : props.error === undefined
              ? ''
              : isNotConfigured(props.error)
                ? 'The server has no renderer, so it cannot rebuild the request.'
                : `The request could not be rebuilt: ${errorMessage(props.error)}`}
        </p>
      }
    >
      {(request) => (
        <>
          <Fact label="rebuilt">
            <Badge kind={request.status}>{request.status}</Badge>
          </Fact>
          <Show when={'reason' in request ? request.reason : undefined}>
            {(reason) => <p class="rail-hint">{reason()}.</p>}
          </Show>
          <Show when={request.status === 'mismatch'}>
            <p class="rail-hint">
              This rebuild does not have the recorded hash, so the model was sent something else.
            </p>
          </Show>
          <Show when={body()}>
            {(text) => (
              <details class="ctx-fold">
                <summary class="micro-label">
                  request body · {formatBytes(new TextEncoder().encode(text()).byteLength)}
                </summary>
                <div class="ctx-request-bar">
                  <button type="button" class="link-button" onClick={() => setExact((was) => !was)}>
                    {exact() ? 'laid out' : 'exact bytes'}
                  </button>
                  <CopyButton text={text()} label="Copy the request body" />
                </div>
                <pre class="ctx-request mono">{exact() ? text() : readable(text())}</pre>
              </details>
            )}
          </Show>
        </>
      )}
    </Show>
  )
}

/** The row of links at the foot of a panel: further in, and back out. */
function Deeper(props: { readonly children: JSX.Element }) {
  return <div class="insp-sec insp-deeper">{props.children}</div>
}

export function Inspector(props: {
  readonly thing: Thing
  readonly chat: readonly ChatItem<TimelineEvent>[]
  /** The events of the path on screen. Every fold here runs over these. */
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly answers: RunAnswers
  readonly hostRecords: readonly HostRecord[]
  readonly onResume: OnResume
  readonly onTry: (runId: string) => void
  /** Start a reply that forks from this message. */
  readonly onReplyHere: (nodeId: string) => void
  readonly onInspect: (thing: Thing) => void
  /** Open the event stream on this thing's first row. */
  readonly onShowEvents: (thing: Thing) => void
  readonly onOpenRecord: (id: string) => void
  readonly onClose: () => void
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

  // Each of these narrows the selection to one kind and finds it in the chat.
  // A thing that is no longer on the path, because another way was taken at a
  // fork, reads as undefined and the panel says so.
  const call = createMemo(() => {
    const thing = props.thing
    if (thing.kind !== 'call') return undefined
    const step = chatRun(thing.runId)?.steps.find((each) => each.stepIndex === thing.stepIndex)
    return step === undefined ? undefined : { thing, step }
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

  const Head = (head: {
    readonly kind: string
    readonly title: string
    readonly hint?: string
  }) => (
    <header class="insp-head">
      <div class="insp-title">
        <p class="micro-label">{head.kind}</p>
        <p class="detail-type mono">{head.title}</p>
        <Show when={head.hint}>
          <p class="rail-hint mono">{head.hint}</p>
        </Show>
      </div>
      <button type="button" class="ghost-button" onClick={() => props.onClose()}>
        close
      </button>
    </header>
  )

  return (
    <section class="rail-section insp">
      <Switch
        fallback={
          <>
            <Head kind={props.thing.kind} title="not on this path" />
            <p class="rail-hint">
              This is down a way the chat is not following. Pick that way at the fork to see it.
            </p>
          </>
        }
      >
        <Match when={call()} keyed>
          {(found) => {
            const one = () => callUpTo(props.events, found.step.index)
            const context = () => contextBefore(props.events, found.step.index, props.tree.nodes)
            const check = () =>
              props.answers.verification?.steps.find(
                (step) => step.stepIndex === found.thing.stepIndex,
              )
            return (
              <>
                <Head
                  kind="model call"
                  title={one()?.model ?? 'model call'}
                  hint={`${runLabel(found.thing.runId)} · step ${found.thing.stepIndex}`}
                />
                <Section title="this call">
                  <Show
                    when={one()}
                    keyed
                    fallback={<p class="rail-hint">No response was recorded for this step.</p>}
                  >
                    {(recorded) => (
                      <>
                        <Show when={recorded.failed}>
                          <Fact label="outcome">
                            <Badge kind="error">failed</Badge>
                          </Fact>
                        </Show>
                        <For each={callRows(recorded)}>
                          {(row) => <Fact label={row.label}>{row.value}</Fact>}
                        </For>
                      </>
                    )}
                  </Show>
                  <Show when={found.step.retries > 0}>
                    <Fact label="sent again">
                      {found.step.retries} {found.step.retries === 1 ? 'time' : 'times'}
                    </Fact>
                  </Show>
                </Section>
                <Section title="did the context check out">
                  <Show
                    when={check()}
                    keyed
                    fallback={
                      <p class="rail-hint">
                        {props.answers.verifyLoading
                          ? 'Checking…'
                          : props.answers.verifyError === undefined
                            ? 'No check was recorded for this step.'
                            : 'The check could not run. The run panel says why.'}
                      </p>
                    }
                  >
                    {(step) => (
                      <Fact label="rebuilt">
                        <Badge kind={step.status}>{step.status}</Badge>
                      </Fact>
                    )}
                  </Show>
                </Section>
                <Section title="what the model saw">
                  <WhatTheModelSaw
                    context={context()}
                    slots={props.answers.slots?.steps.find(
                      (step) => step.stepIndex === found.thing.stepIndex,
                    )}
                    request={props.answers.request}
                  />
                </Section>
                <Section title="the request as sent">
                  <RequestAsSent
                    request={props.answers.request}
                    loading={props.answers.requestLoading}
                    error={props.answers.requestError}
                  />
                </Section>
                <Deeper>
                  <button
                    type="button"
                    class="link-button"
                    onClick={() => props.onInspect({ kind: 'run', runId: found.thing.runId })}
                  >
                    {runLabel(found.thing.runId)}
                  </button>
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

        <Match when={run()} keyed>
          {(found) => (
            <>
              <Head
                kind="run"
                title={`run ${found.recorded.sequence}`}
                hint={String(found.recorded.runId)}
              />
              <RunSections
                run={found.recorded}
                totals={
                  found.chat === undefined
                    ? undefined
                    : spendUpTo(props.events, found.chat.lastIndex).run
                }
                answers={props.answers}
                hostRecords={props.hostRecords}
                onResume={props.onResume}
                onTry={props.onTry}
              />
              <Show when={(found.chat?.steps.length ?? 0) > 0}>
                <Section title="its steps">
                  <For each={found.chat?.steps}>
                    {(step) => (
                      <button
                        type="button"
                        class="link-button"
                        onClick={() =>
                          props.onInspect({
                            kind: 'call',
                            runId: found.thing.runId,
                            stepIndex: step.stepIndex,
                          })
                        }
                      >
                        step {step.stepIndex}
                      </button>
                    )}
                  </For>
                </Section>
              </Show>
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
          )}
        </Match>

        <Match when={tool()} keyed>
          {(found) => {
            const records = () =>
              props.hostRecords.filter((record) => record.toolCallId === found.toolCallId)
            return (
              <>
                <Head
                  kind="tool call"
                  title={found.name}
                  hint={[
                    runLabel(found.runId),
                    found.stepIndex === undefined ? '' : `step ${found.stepIndex}`,
                  ]
                    .filter((part) => part !== '')
                    .join(' · ')}
                />
                <Section title="this call">
                  <Fact label="id">
                    <span class="mono">{found.toolCallId}</span>
                  </Fact>
                  <Fact label="outcome">
                    <Badge kind={toolBadge(found)}>{toolWord(found)}</Badge>
                  </Fact>
                  <Show when={found.durationMs !== undefined}>
                    <Fact label="took">{formatMs(found.durationMs)}</Fact>
                  </Show>
                  <Show when={found.problem} keyed>
                    {(problem) => <Fact label="what went wrong">{problem}</Fact>}
                  </Show>
                  <For each={found.events}>
                    {(event) => (
                      <Fact label={clockTime(event.ts)}>
                        <span class="mono">{event.type}</span>
                      </Fact>
                    )}
                  </For>
                </Section>
                <Show when={found.arguments} keyed>
                  {(asked) => (
                    <div class="insp-sec">
                      <Recorded parts={[asked]} label="arguments" />
                    </div>
                  )}
                </Show>
                <Show when={found.result} keyed>
                  {(result) => (
                    <div class="insp-sec">
                      <Recorded parts={result.parts} label="result" />
                    </div>
                  )}
                </Show>
                <Show when={records().length > 0}>
                  <Section title="host records">
                    <For each={records()}>
                      {(record) => <HostRecordLine record={record} onOpen={props.onOpenRecord} />}
                    </For>
                  </Section>
                </Show>
                <Deeper>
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
                      the model call that asked for it
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="link-button"
                    onClick={() =>
                      props.onShowEvents({ kind: 'tool', toolCallId: found.toolCallId })
                    }
                  >
                    show events
                  </button>
                </Deeper>
              </>
            )
          }}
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
            return (
              <>
                <Head
                  kind="message"
                  title={found.node.role}
                  hint={[
                    found.node.ts === undefined ? '' : clockTime(found.node.ts),
                    runLabel(found.runId),
                  ]
                    .filter((part) => part !== '')
                    .join(' · ')}
                />
                <Section title="this message">
                  <Fact label="node">
                    <span class="mono">{found.node.nodeId}</span>
                  </Fact>
                  <Show when={found.node.interrupted}>
                    <Fact label="cut off">yes, mid-answer</Fact>
                  </Show>
                  <Show
                    when={textOf(found.node) === undefined && found.node.parts.length > 0}
                    fallback={<p class="ctx-text insp-quote">{nodePreview(found.node)}</p>}
                  >
                    <ContentParts parts={found.node.parts} />
                  </Show>
                </Section>
                <Section title="where it sits">
                  <Fact label="branch">{position().branchReason ?? 'the original line'}</Fact>
                  <Fact label="messages by here">
                    {position().messagesSoFar} of {position().messagesOnPath} on this path
                  </Fact>
                  <Fact label="splits ahead">
                    {position().forksAhead === 0
                      ? 'none, this path runs to the end'
                      : position().forksAhead}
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

/**
 * What one model call was sent. The context is read as of the step's response,
 * and the reply that response produced is left off the end, because the model
 * wrote that message and never read it.
 */
function contextBefore(
  events: readonly TimelineEvent[],
  index: number,
  nodes: ConversationTreeView['nodes'],
): Context {
  // The request that opened this step is the last moment before the answer.
  const response = events[index]
  let at = index
  for (let back = index; back >= 0; back -= 1) {
    const event = events[back]
    if (event === undefined) continue
    if (event.runId !== response?.runId || event.stepIndex !== response?.stepIndex) continue
    if (event.type === 'model.request.started' || event.type === 'context.assembled') {
      at = back
      break
    }
  }
  return contextUpTo(events, at, nodes)
}

export function toolWord(call: ChatToolCall): string {
  if (call.status === 'open') return 'waiting'
  if (call.status === 'completed') return call.isError ? 'error result' : 'ok'
  return call.status
}

export function toolBadge(call: ChatToolCall): string {
  if (call.status === 'open') return 'muted'
  return call.status === 'completed' && !call.isError ? 'ok' : 'error'
}
