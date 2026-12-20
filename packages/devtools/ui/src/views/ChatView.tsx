/**
 * The conversation as a chat, and the first thing a reader sees.
 *
 * Replies are drawn as Markdown, one block per recorded part. Tool calls sit in
 * the same column as the messages, each as a one-line card. Under each run's
 * last message is one quiet line that sums the run up.
 *
 * A message opens in place to what was recorded about it. A tool card opens in
 * place to its arguments and result. A fork marker opens to the other ways the
 * conversation went. A run line, and "inspect" on a tool card, reveal their
 * rows in the inspector beside the chat, which shows each run in full.
 *
 * Trouble is marked here and never left for a deeper level: a failed tool, a
 * model request sent again, a run still waiting. A reply a guardrail checked
 * wears the verdict, and a run whose check changed or blocked a reply says so
 * on its line.
 */

import type { HostRecord, TimelineRun } from '../../../dist/index.js'
import type {
  ConversationTimeline,
  ConversationTreeView,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'
import { optionStats } from '../branch.js'
import {
  argumentsLine,
  guardrailBadge,
  sameThing,
  textsOf,
  type ChatItem,
  type ChatRun,
  type ChatToolCall,
  type Thing,
} from '../chat.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { ContentParts, nodePreview } from '../components/ContentParts.jsx'
import { Markdown } from '../components/Markdown.jsx'
import { spendUpTo } from '../folds.js'
import { formatExactMs, formatRollup, formatSpend, formatTokens } from '../format.js'
import { findReport } from '../run-report.js'
import type { BranchOption, StreamItem } from '../stream.js'
import { HostRecordLine, Recorded, toolBadge, toolWord } from './pieces.jsx'
import { runElapsed } from './RunSections.jsx'
import { MessageDetail } from './MessageDetail.jsx'

type Node = ConversationTreeView['nodes'][number]
type MessageItem = Extract<ChatItem<TimelineEvent>, { kind: 'message' }>

/** A name for a chat item that stays the same when a new event rebuilds the list. */
function idOf(item: ChatItem<TimelineEvent>): string {
  if (item.kind === 'message') return `message:${item.node.nodeId}`
  if (item.kind === 'tool') return `tool:${item.call.toolCallId}`
  if (item.kind === 'run') return `run:${item.run.runId}`
  return `fork:${item.atNodeId}`
}

/** Adds a key to a set of open things, or takes it out when it is already there. */
function flip(set: (update: (was: ReadonlySet<string>) => ReadonlySet<string>) => void) {
  return (key: string): void => {
    set((was) => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }
}

export function ChatView(props: {
  readonly chat: readonly ChatItem<TimelineEvent>[]
  /** The events of the path on screen, which the run lines count over. */
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly nodeById: ReadonlyMap<string, Node>
  readonly hostRecords: readonly HostRecord[]
  /** What holds the inspector's focused row, so its place in the chat is ringed. */
  readonly selected: Thing | undefined
  /** The messages open in place, by node id. */
  readonly openMessages: ReadonlySet<string>
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
  readonly onChoose: (atNodeId: string, nodeId: string) => void
  readonly onReplyHere: (nodeId: string) => void
  readonly onOpenRecord: (id: string) => void
}) {
  // Held by id, so a card stays open when a new event rebuilds the list.
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set())
  const [raw, setRaw] = createSignal<ReadonlySet<string>>(new Set())
  const toggle = flip(setOpened)
  const toggleRaw = flip(setRaw)

  // The list is drawn by id. A string that was already on screen keeps its row,
  // so an arriving event adds a row and leaves every open card as it was.
  const ids = createMemo(() => props.chat.map(idOf))
  const byId = createMemo(() => new Map(props.chat.map((item) => [idOf(item), item] as const)))

  const runOf = (runId: string): TimelineRun | undefined =>
    props.timeline.runs.find((run) => String(run.runId) === runId)
  const isSelected = (thing: Thing): boolean => sameThing(props.selected, thing)

  const Message = (given: { readonly item: MessageItem }) => {
    const node = (): Node => given.item.node
    const thing: Thing = { kind: 'message', nodeId: given.item.node.nodeId }
    const words = (): readonly string[] | undefined => textsOf(node())
    const fromModel = (): boolean => node().role === 'assistant'
    const call: Thing | undefined =
      given.item.runId !== undefined && given.item.stepIndex !== undefined
        ? { kind: 'call', runId: given.item.runId, stepIndex: given.item.stepIndex }
        : undefined
    return (
      // A reply that only calls tools has no words of its own. Its cards say
      // everything, so the empty message is left out.
      <Show when={node().parts.length > 0 || node().interrupted || node().toolCalls === undefined}>
        <article
          class="chat-msg"
          classList={{
            [`chat-msg-${node().role}`]: true,
            selected:
              props.openMessages.has(given.item.node.nodeId) ||
              (call !== undefined && isSelected(call)),
          }}
        >
          <Show when={node().role !== 'user' && node().role !== 'assistant'}>
            <p class="micro-label">{node().role}</p>
          </Show>
          <div class="chat-body">
            <Switch fallback={<ContentParts parts={node().parts} />}>
              <Match when={words() !== undefined && fromModel() && !raw().has(node().nodeId)}>
                <For each={words()}>{(text) => <Markdown source={text} />}</For>
              </Match>
              <Match when={words() !== undefined}>
                <For each={words()}>
                  {(text) => (
                    <p class="chat-plain" classList={{ mono: fromModel() }}>
                      {text}
                    </p>
                  )}
                </For>
              </Match>
              <Match when={node().parts.length === 0}>
                <p class="dim">No content.</p>
              </Match>
            </Switch>
            <Show when={node().interrupted}>
              <span class="chat-interrupted">interrupted</span>
            </Show>
          </div>
          <div class="chat-acts">
            <Show when={given.item.askedAgain} keyed>
              {(steps) => (
                <button
                  type="button"
                  class="link-button"
                  title="A guardrail held back the model's earlier reply and asked it to write the reply again with a note. Open the step it held back to see the text and the note."
                  onClick={() => {
                    const held = steps.at(-1)
                    if (given.item.runId !== undefined && held !== undefined) {
                      props.onInspect({
                        kind: 'call',
                        runId: given.item.runId,
                        stepIndex: held,
                        section: 'response',
                      })
                    }
                  }}
                >
                  <Badge kind="unavailable">
                    {steps.length === 1 ? 'asked again' : `asked again ${steps.length} times`}
                  </Badge>
                </button>
              )}
            </Show>
            <Show when={given.item.guardrail} keyed>
              {(checked) => (
                <button
                  type="button"
                  class="link-button"
                  title={`${checked.checks.map((check) => `${check.guardrailId}${check.ending === true ? ' (a tool’s ending)' : ''}: ${check.verdict}`).join('\n')}\nOpen the model call to see the checks.`}
                  onClick={() => {
                    const { runId, stepIndex } = given.item
                    if (runId !== undefined && stepIndex !== undefined) {
                      props.onInspect({ kind: 'call', runId, stepIndex, section: 'response' })
                    }
                  }}
                >
                  <Badge kind={guardrailBadge(checked.verdict).kind}>
                    {guardrailBadge(checked.verdict).word}
                    {checked.checks.length > 1 ? ` · ${checked.checks.length} checks` : ''}
                    {checked.reasons.length === 0 ? '' : ` · ${checked.reasons.join(', ')}`}
                  </Badge>
                </button>
              )}
            </Show>
            <Show when={fromModel() && words() !== undefined}>
              <button type="button" onClick={() => toggleRaw(node().nodeId)}>
                {raw().has(node().nodeId) ? 'rendered' : 'raw'}
              </button>
            </Show>
            <Show when={call} keyed>
              {(found) => (
                <button type="button" onClick={() => props.onInspect(found)}>
                  inspect model call
                </button>
              )}
            </Show>
            <button type="button" onClick={() => props.onReplyHere(node().nodeId)}>
              reply here
            </button>
            <button
              type="button"
              aria-expanded={props.openMessages.has(node().nodeId)}
              onClick={() => props.onInspect(thing)}
            >
              {props.openMessages.has(node().nodeId) ? 'close' : 'inspect'}
            </button>
          </div>
          <Show when={props.openMessages.has(node().nodeId)}>
            <MessageDetail
              item={given.item}
              events={props.events}
              items={props.items}
              tree={props.tree}
              onInspect={props.onInspect}
              onShowEvents={props.onShowEvents}
            />
          </Show>
        </article>
      </Show>
    )
  }

  const Tool = (item: { readonly call: ChatToolCall<TimelineEvent> }) => {
    const call = (): ChatToolCall<TimelineEvent> => item.call
    const key = `tool:${item.call.toolCallId}`
    const thing: Thing = { kind: 'tool', toolCallId: item.call.toolCallId }
    const records = () =>
      props.hostRecords.filter((record) => record.toolCallId === call().toolCallId)
    return (
      <div
        class="chat-card"
        classList={{
          open: opened().has(key),
          troubled: toolBadge(call()) === 'error',
          selected: isSelected(thing),
        }}
      >
        <button
          type="button"
          class="chat-card-head"
          aria-expanded={opened().has(key)}
          onClick={() => toggle(key)}
        >
          <span class="chat-chevron" aria-hidden="true">
            ›
          </span>
          <span class="chat-tool-name mono">{call().name}</span>
          <span class="chat-tool-args mono">{argumentsLine(call().arguments)}</span>
          <Badge kind={toolBadge(call())}>{toolWord(call())}</Badge>
          <Show when={call().durationMs !== undefined}>
            <span class="mono dim">{formatExactMs(call().durationMs)}</span>
          </Show>
        </button>
        <Show when={opened().has(key)}>
          <div class="chat-card-body">
            <Show when={call().arguments} keyed>
              {(asked) => <Recorded parts={[asked]} label="arguments" />}
            </Show>
            <Show when={call().problem} keyed>
              {(problem) => <p class="chat-problem">{problem}</p>}
            </Show>
            <Show
              when={call().result}
              keyed
              fallback={
                <Show when={call().status === 'open'}>
                  <p class="rail-hint">Nothing has answered this call yet.</p>
                </Show>
              }
            >
              {(result) => <Recorded parts={result.parts} label="result" />}
            </Show>
            <Show when={records().length > 0}>
              <p class="micro-label">host records</p>
              <For each={records()}>
                {(record) => <HostRecordLine record={record} onOpen={props.onOpenRecord} />}
              </For>
            </Show>
            <div class="chat-links">
              <button type="button" class="link-button" onClick={() => props.onInspect(thing)}>
                inspect
              </button>
              <button type="button" class="link-button" onClick={() => props.onShowEvents(thing)}>
                show events
              </button>
            </div>
          </div>
        </Show>
      </div>
    )
  }

  const Run = (item: { readonly run: ChatRun }) => {
    const run = (): ChatRun => item.run
    const thing: Thing = { kind: 'run', runId: item.run.runId }
    const recorded = () => runOf(run().runId)
    const totals = () => spendUpTo(props.events, run().lastIndex).run
    const report = () => findReport(props.timeline.reports, run().runId)
    // Checks that changed or blocked a reply. An allow is already on the reply.
    const intervened = () =>
      run().steps.filter(
        (step) =>
          step.guardrail !== undefined &&
          step.guardrail.verdict !== 'allow' &&
          step.guardrail.verdict !== 'retry',
      ).length
    // Steps whose reply a check held back and asked the model to write again.
    const askedAgain = () =>
      run().steps.filter((step) => step.guardrail?.verdict === 'retry').length
    const checkFailed = () => run().steps.some((step) => step.guardrail?.verdict === 'error')
    // Records the host made under this run outside any tool call. A record
    // made inside a call shows in that call's card.
    const loose = () =>
      props.hostRecords.filter(
        (record) => String(record.runId) === run().runId && record.toolCallId === undefined,
      )
    const summary = (): string => {
      const parts = [`${run().steps.length} ${run().steps.length === 1 ? 'step' : 'steps'}`]
      const found = recorded()
      const built = report()
      const elapsed =
        built === undefined
          ? found === undefined
            ? undefined
            : runElapsed(found)
          : built.time.elapsedMs
      if (elapsed !== undefined) parts.push(formatExactMs(elapsed))
      // Everything the run's requests sent, cache reads and writes included,
      // so the figure does not shrink when the cache is warm. The report's
      // counts take in the runs beneath and the model calls the host recorded.
      const tokens = (() => {
        const reported = report()
        if (reported === undefined) return undefined
        const { modelCalls, hostRecords } = reported.tokens
        return {
          inputTokens: modelCalls.inputTokens + hostRecords.inputTokens,
          outputTokens: modelCalls.outputTokens + hostRecords.outputTokens,
          cacheReadTokens: modelCalls.cacheReadTokens + hostRecords.cacheReadTokens,
          cacheWriteTokens: modelCalls.cacheWriteTokens + hostRecords.cacheWriteTokens,
        }
      })()
      const counted = totals()
      if (tokens !== undefined && tokens.inputTokens + tokens.outputTokens > 0) {
        const sent = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens
        parts.push(`${formatTokens(sent)} in`, `${formatTokens(tokens.outputTokens)} out`)
      } else if (tokens === undefined && counted !== undefined && counted.modelCalls > 0) {
        const sent = counted.inputTokens + counted.cachedTokens + counted.cacheWriteTokens
        parts.push(`${formatTokens(sent)} in`, `${formatTokens(counted.outputTokens)} out`)
      }
      // The money comes from the server. The report's figure is the whole
      // run: its model calls, the host's records and every run beneath. A
      // figure that leaves something out reads "at least".
      const spend =
        built === undefined
          ? found === undefined
            ? undefined
            : formatSpend(found.metrics)
          : formatRollup(built.cost)
      if (spend !== undefined) parts.push(spend)
      return parts.join(' · ')
    }
    return (
      <div class="chat-run" classList={{ selected: isSelected(thing) }}>
        <button
          type="button"
          class="chat-run-head"
          title="Show this run in the inspector"
          onClick={() => props.onInspect(thing)}
        >
          <span class="mono">run {recorded()?.sequence ?? run().runId}</span>
          <Show when={recorded()} keyed>
            {(found) => <Badge kind={outcomeKind(found.outcome)}>{found.outcome}</Badge>}
          </Show>
          <span>{summary()}</span>
          <Show when={recorded()?.parentRunId !== undefined}>
            <Badge kind="muted">
              inside run {runOf(String(recorded()?.parentRunId))?.sequence ?? '?'}
            </Badge>
          </Show>
          <Show when={run().troubledTools > 0}>
            <Badge kind="error">
              {run().troubledTools} {run().troubledTools === 1 ? 'tool call' : 'tool calls'} failed
            </Badge>
          </Show>
          <Show when={intervened() > 0}>
            <Badge kind={checkFailed() ? 'error' : 'unavailable'}>
              {checkFailed()
                ? 'guardrail check failed'
                : `guardrail changed ${intervened()} ${intervened() === 1 ? 'reply' : 'replies'}`}
            </Badge>
          </Show>
          <Show when={askedAgain() > 0}>
            <Badge kind="unavailable">
              guardrail asked again {askedAgain()} {askedAgain() === 1 ? 'time' : 'times'}
            </Badge>
          </Show>
          <Show when={run().retries > 0}>
            <Badge kind="unavailable">
              {run().retries} {run().retries === 1 ? 'retry' : 'retries'}
            </Badge>
          </Show>
        </button>
        {/* With no report, the inspector has no row for a record made
            outside a tool call, so it is listed here. */}
        <Show when={report() === undefined && loose().length > 0}>
          <div class="chat-steps">
            <For each={loose()}>
              {(record) => <HostRecordLine record={record} onOpen={props.onOpenRecord} />}
            </For>
          </div>
        </Show>
      </div>
    )
  }

  const Fork = (fork: { readonly atNodeId: string; readonly options: readonly BranchOption[] }) => {
    const key = `fork:${fork.atNodeId}`
    const chosen = () => fork.options.findIndex((option) => option.chosen)
    const opening = (option: BranchOption): string => {
      const node = props.nodeById.get(option.showsNodeId)
      return node === undefined ? option.showsNodeId : nodePreview(node)
    }
    return (
      <div class="chat-fork" classList={{ open: opened().has(key) }}>
        <button
          type="button"
          class="chat-fork-head"
          aria-expanded={opened().has(key)}
          onClick={() => toggle(key)}
        >
          <span class="chat-chevron" aria-hidden="true">
            ›
          </span>
          <span>
            {fork.options.length} ways from here · following way {chosen() + 1} (
            {fork.options[chosen()]?.reason ?? 'the original line'})
          </span>
        </button>
        <Show when={opened().has(key)}>
          <div class="chat-ways">
            <For each={fork.options}>
              {(option, at) => (
                <div class="chat-way" classList={{ chosen: option.chosen }}>
                  <span class="mono">way {at() + 1}</span>
                  <Badge kind="muted">{option.reason ?? 'the original line'}</Badge>
                  <span class="chat-way-text">{opening(option)}</span>
                  <span class="dim">
                    {optionStats(option, props.nodeById.get(fork.atNodeId)?.ts)}
                  </span>
                  <Show when={!option.chosen} fallback={<span class="dim">being followed</span>}>
                    <button
                      type="button"
                      class="follow-way"
                      onClick={() => props.onChoose(fork.atNodeId, option.nodeId)}
                    >
                      follow this way
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <div class="chat-view">
      <Show
        when={props.chat.length > 0}
        fallback={<p class="dim chat-empty">Nothing said yet. Send the first message below.</p>}
      >
        <For each={ids()}>
          {(id) => {
            const item = () => byId().get(id)
            const as = <K extends ChatItem['kind']>(kind: K) => {
              const found = item()
              return found?.kind === kind
                ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the kind was just checked
                  (found as Extract<ChatItem<TimelineEvent>, { kind: K }>)
                : undefined
            }
            return (
              <Switch>
                <Match when={as('message')}>{(message) => <Message item={message()} />}</Match>
                <Match when={as('tool')}>{(tool) => <Tool call={tool().call} />}</Match>
                <Match when={as('run')}>{(run) => <Run run={run().run} />}</Match>
                <Match when={as('fork')}>
                  {(fork) => <Fork atNodeId={fork().atNodeId} options={fork().options} />}
                </Match>
              </Switch>
            )
          }}
        </For>
      </Show>
    </div>
  )
}
