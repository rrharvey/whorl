/**
 * The sections of one model call in the inspector's outline.
 *
 * Request is what was sent. Response is what came back. Usage and timing is the
 * tokens, what they cost and where the time went. The last is what changed
 * since the request before. Each opens under the call's row, and each has a
 * one-line summary the row shows while it is shut.
 *
 * Labels are plain words, with the recorded field's name in the hover, and
 * every value is the recorded one.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type {
  ConversationTimeline,
  ConversationTreeView,
  StepVerification,
  TimelineEvent,
} from '../../../dist/advanced.js'
import { createMemo, For, Match, Show, Switch } from 'solid-js'
import {
  guardrailCheck,
  inputTotal,
  stepEventLines,
  usageLines,
  type CallDetail,
  type Phase,
} from '../call.js'
import { guardrailBadge, type Thing } from '../chat.js'
import { Badge } from '../components/Badge.jsx'
import { recordedPart } from '../components/ContentParts.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { describeEvent, stopPhrase } from '../event-detail.js'
import { contextUpTo, type Context } from '../folds.js'
import { fieldWords } from '../field-words.js'
import {
  formatCallCost,
  formatExactBytes,
  formatExactMs,
  formatInt,
  formatMoney,
  formatRate,
  formatShare,
  formatTook,
} from '../format.js'
import type { CallSection } from '../outline.js'
import { DiffTab, type StepRef } from './DiffTab.jsx'
import { Payload } from '../components/Payload.jsx'
import { Callout, CliFoot, Exact, ExactParts, Fold } from './pieces.jsx'
import { RequestTab } from './RequestTab.jsx'
import { Fact, PartFact, type RunAnswers } from './RunSections.jsx'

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

/** Why the model stopped, when it stopped before it was done. A finished reply or a tool call is the usual end. */
function cutShort(reason: string | undefined): string | undefined {
  return reason === undefined || reason === 'end' || reason === 'tool-use'
    ? undefined
    : stopPhrase(reason)
}

/**
 * One check on the reply: what it decided, why, and any text it held back. It
 * shows under the check's own row, and in the Response of the call it read.
 */
export function CheckDetail(props: {
  readonly call: Call
  /** Its place among the checks that read this step. */
  readonly at: number
  readonly onInspect: (thing: Thing) => void
}) {
  const event = () => props.call.guardrails[props.at]
  return (
    <Show when={event()} keyed>
      {(found) => {
        const check = guardrailCheck(found)
        return (
          <div class="req-group">
            <p class="mono req-group-title">
              check · {check.guardrailId ?? '?'}
              <Show when={check.guardrailVersion}> v{check.guardrailVersion}</Show>
              {/* Checks run in the order the host listed them, each on the text the one before let through. */}
              <Show when={props.call.guardrails.length > 1}>
                <span class="dim">
                  {' '}
                  · check {props.at + 1} of {props.call.guardrails.length}
                </span>
              </Show>{' '}
              <span title="What the check decided about the model's text.">
                <Badge kind={guardrailBadge(check.verdict).kind}>{check.verdict}</Badge>
              </span>
            </p>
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
            <Show when={withheldText(check.withheld)} keyed>
              {(words) => (
                <>
                  <p class="rail-hint">
                    Held back:{' '}
                    {check.fromToolCall === undefined
                      ? 'the text this check was handed'
                      : 'the ending the tool offered'}
                    . It is kept here for review, and was never sent or put in the conversation.
                  </p>
                  <Exact text={words} />
                </>
              )}
            </Show>
            <Show when={withheldText(check.note)} keyed>
              {(words) => (
                <>
                  <p class="rail-hint">What the check told the model before it tried again:</p>
                  <Exact text={words} />
                </>
              )}
            </Show>
            <Fold title="check details">
              <Show when={check.durationMs !== undefined}>
                <Fact
                  field="durationMs"
                  hint="How long the check took, including any call the host made inside it."
                >
                  {formatExactMs(check.durationMs)}
                </Fact>
              </Show>
              <Show when={check.headNodeId} keyed>
                {(nodeId) => (
                  <Fact field="headNodeId" hint="The last node of the path the check read.">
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
                <Fact field="toolCallIds" hint="The calls the model asked for beside the text.">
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
              <p class="rail-hint">
                The check is your code. If it called a model, Whorl did not see that call. Your own
                record of it is under run <span class="mono">{props.call.runId}</span>
                <Show when={check.event.stepId} keyed>
                  {(stepId) => (
                    <>
                      {' '}
                      and step <span class="mono">{stepId}</span>
                    </>
                  )}
                </Show>
                .
              </p>
              <JsonView value={check.event.payload} label="as recorded" />
            </Fold>
          </div>
        )
      }}
    </Show>
  )
}

/**
 * What came back. Anything that went wrong is first, then the reply and the
 * tools it asked for, then what each check decided. Ids and counts are folded
 * away at the end.
 */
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
              {props.call.abandoned === true
                ? 'The model call never finished'
                : 'The model call failed'}
              <Show when={failure.code}> · code {failure.code}</Show>
              <Show when={failure.status !== undefined}> · status {failure.status}</Show>
              <Show when={failure.retriable !== undefined}>
                {failure.retriable === true
                  ? ' · worth trying again'
                  : ' · trying again will not help'}
              </Show>
              <Show when={failure.message}>
                <span class="callout-detail">{failure.message}</span>
              </Show>
              <Show when={props.call.abandoned === true}>
                <span class="callout-detail">
                  The process that sent the request died, and recovery closed the call later. No
                  response was recorded, and the provider may have billed it.
                </span>
              </Show>
            </Callout>
          )}
        </Show>
        <Show when={props.call.partial} keyed>
          {(parts) => (
            <div class="req-group">
              <p class="mono req-group-title">what streamed before the call failed</p>
              <ExactParts
                parts={parts.flatMap((part) => {
                  const read = recordedPart(part)
                  return read === undefined ? [] : [read]
                })}
              />
            </div>
          )}
        </Show>
        <Show when={cutShort(props.call.stopReason)} keyed>
          {(why) => <Callout kind="warn">The model stopped because {why}.</Callout>}
        </Show>
      </Show>

      <Show when={reply()} keyed>
        {(node) => (
          <>
            <Show when={node.interrupted}>
              <p class="rail-hint">The reply was cut off part-way.</p>
            </Show>
            <Payload parts={node.parts} label="reply" startOpen />
            <For each={node.toolCalls}>
              {(asked) => (
                <Payload
                  parts={[asked.arguments]}
                  label={`asked for ${asked.name}`}
                  action={
                    <button
                      type="button"
                      class="link-button"
                      title={`Go to the call, ${asked.toolCallId}`}
                      onClick={() =>
                        props.onInspect({ kind: 'tool', toolCallId: asked.toolCallId })
                      }
                    >
                      go to call
                    </button>
                  }
                />
              )}
            </For>
          </>
        )}
      </Show>

      <For each={props.call.guardrails}>
        {(_, at) => <CheckDetail call={props.call} at={at()} onInspect={props.onInspect} />}
      </For>

      <Show when={props.call.missedToolCall !== undefined}>
        <div class="req-group">
          <p class="mono req-group-title">a tool call that could not be read</p>
          <p class="rail-hint">
            The model wrote something shaped like a tool call that could not be read as one.
          </p>
          <JsonView value={props.call.missedToolCall} label="what it wrote" />
        </div>
      </Show>

      <Show when={props.call.invalidReply !== undefined}>
        <div class="req-group">
          <p class="mono req-group-title">a reply in the wrong format</p>
          <p class="rail-hint">
            The reply missed the step's reply schema, so it never became a message. The problem says
            why.
          </p>
          <JsonView value={props.call.invalidReply} label="the reply and the problem" />
        </div>
      </Show>

      <Show when={props.call.response}>
        <Fold title="response details">
          <Show when={props.call.stopReason} keyed>
            {(stop) => (
              <Fact field="stopReason" hint={`The model stopped because ${stopPhrase(stop)}.`}>
                {stop}
              </Fact>
            )}
          </Show>
          <Show when={props.call.deltaCount !== undefined}>
            <Fact field="deltaCount" hint="How many pieces the answer arrived in.">
              {formatInt(props.call.deltaCount ?? 0)}
            </Fact>
          </Show>
          <Show when={props.call.retries.length > 0}>
            <Fact label="retries" hint="Attempts that failed and were sent again first.">
              {props.call.retries.length}
            </Fact>
          </Show>
          <Show when={reply()} keyed>
            {(node) => (
              <>
                <Fact field="nodeId" hint="The message the reply was saved as.">
                  <button
                    type="button"
                    class="link-button mono"
                    onClick={() => props.onInspect({ kind: 'message', nodeId: node.nodeId })}
                  >
                    {node.nodeId}
                  </button>
                </Fact>
                <For each={node.parts}>{(part) => <PartFact part={part} label="reply" />}</For>
                <Show when={node.reasoning} keyed>
                  {(reasoning) => (
                    <>
                      <PartFact part={reasoning.content} label={`kept for ${reasoning.provider}`} />
                      <Payload
                        parts={[reasoning.content]}
                        label={`kept for ${reasoning.provider}`}
                        hint="its reasoning and ids, sent back with the next request"
                      />
                    </>
                  )}
                </Show>
              </>
            )}
          </Show>
        </Fold>
      </Show>

      <CliFoot
        command={`whorl runs trace ${props.call.runId} --step ${props.call.stepIndex} --conversation ${props.conversationId}`}
      />
    </div>
  )
}

/** Tokens by usage field, each with its rate and cost. */
function Usage(props: { readonly call: Call; readonly timeline: ConversationTimeline }) {
  const lines = () => usageLines(props.call)
  const cost = () => props.call.priced?.cost
  const currency = () => {
    const found = cost()
    return found?.state === 'priced' ? found.currency : (props.timeline.priceSheet?.currency ?? '')
  }
  const sent = () => inputTotal(props.call.usage)
  return (
    <div class="req-group">
      <p class="mono req-group-title">tokens and cost</p>
      <Show
        when={props.call.usage}
        fallback={<p class="rail-hint">The provider reported no usage for this call.</p>}
      >
        <table class="ptable">
          <thead>
            <tr>
              <th>kind of token</th>
              <th class="num">tokens</th>
              <th class="num">cost</th>
              <th class="num">rate</th>
            </tr>
          </thead>
          <tbody>
            <For each={lines()}>
              {(line) => (
                <tr>
                  <td title={`Recorded as ${line.field}.`}>{fieldWords(line.field)}</td>
                  <td
                    class="num mono"
                    title={
                      line.tokens === undefined
                        ? 'The provider did not report this field. It is not a zero.'
                        : undefined
                    }
                  >
                    {line.tokens === undefined ? 'not reported' : formatInt(line.tokens)}
                  </td>
                  <td class="num mono">{line.cost === undefined ? '—' : line.cost.toFixed(6)}</td>
                  <td class="num mono dim">{formatRate(line.ratePerMillion, currency())}</td>
                </tr>
              )}
            </For>
            <Show when={props.call.usage?.reasoningTokens} keyed>
              {(reasoning) => (
                <tr title="Output tokens the model spent thinking. The output row counts and prices them. Recorded as reasoningTokens.">
                  <td class="dim">{fieldWords('reasoningTokens')}</td>
                  <td class="num mono dim">{formatInt(reasoning)}</td>
                  <td />
                  <td />
                </tr>
              )}
            </Show>
          </tbody>
          <tfoot>
            <tr>
              <td>total</td>
              <td class="num mono">{formatInt(sent() + (props.call.usage?.outputTokens ?? 0))}</td>
              <td class="num mono">
                <Show when={cost()?.state === 'priced' ? cost() : undefined} keyed fallback="—">
                  {(found) =>
                    'amount' in found ? formatCallCost(found.amount, found.currency) : ''
                  }
                </Show>
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
        <Show when={cost()?.state === 'priced' ? undefined : cost()} keyed>
          {(found) => (
            <Fact label="cost" hint="Why this call has no price.">
              no price · {'reason' in found ? found.reason : ''}
              {'field' in found && found.field !== undefined ? ` · ${fieldWords(found.field)}` : ''}
            </Fact>
          )}
        </Show>
        <Show
          when={props.call.usage?.cacheReadTokens !== undefined}
          fallback={
            <Fact
              label="cache share"
              hint="The provider did not report what the cache covered, so the share is unknown."
            >
              not reported
            </Fact>
          }
        >
          <Fact label="cache share" hint="How much of all input was read from the cache.">
            {formatShare(props.call.usage?.cacheReadTokens ?? 0, sent())}
          </Fact>
        </Show>
      </Show>
      <Fold title="token details">
        <Show when={props.call.usage}>
          <Fact
            label="all input"
            hint="New input, input read from the cache and input written to it, added up."
          >
            {formatInt(sent())}
          </Fact>
        </Show>
        <Show when={cost()?.state === 'priced' ? cost() : undefined} keyed>
          {(found) => (
            <Fact
              field="priceSheetVersion"
              hint="The price sheet the rates and the cost came from."
            >
              {found.priceSheetVersion}
            </Fact>
          )}
        </Show>
        <Show when={props.call.renderedBytes !== undefined}>
          <Fact field="renderedBytes" hint="The size of the request body.">
            {formatExactBytes(props.call.renderedBytes ?? 0)}
          </Fact>
        </Show>
        <Show when={props.call.providerUsage !== undefined}>
          <JsonView
            value={props.call.providerUsage}
            label="token counts as the model provider sent them"
          />
        </Show>
      </Fold>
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
function Timing(props: { readonly call: Call }) {
  const whole = () => props.call.phases.reduce((sum, phase) => sum + phase.ms, 0)
  const streaming = () => props.call.phases.find((phase) => phase.kind === 'streaming')
  const rate = (): { readonly value: string; readonly hint: string } | undefined => {
    const measured = props.call.priced?.outputTokensPerSecond
    if (measured !== undefined) {
      return {
        value: measured.toFixed(1),
        hint: 'Output tokens over the time from the first token to the last.',
      }
    }
    const stretch = streaming()
    const output = props.call.usage?.outputTokens
    if (stretch === undefined || output === undefined || stretch.ms <= 0) return undefined
    return {
      value: (output / (stretch.ms / 1000)).toFixed(1),
      hint: `Output tokens over the time from ${stretch.from}.`,
    }
  }
  return (
    <div class="req-group">
      <p class="mono req-group-title">where the time went</p>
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
          label="in all"
          hint="From sending the request to the end of the answer, retries and their waits included."
        >
          {formatExactMs(props.call.latencyMs)}
        </Fact>
      </Show>
      <Show when={rate()} keyed>
        {(found) => (
          <Fact label="tokens a second" hint={found.hint}>
            {found.value}
          </Fact>
        )}
      </Show>
      <Show when={props.call.firstTokenAt === undefined && props.call.response !== undefined}>
        <p class="rail-hint">
          The provider did not report when the first token came, so the time to the first token and
          the streaming time cannot be told apart.
        </p>
      </Show>

      <Show when={props.call.retries.length > 0}>
        <div class="req-group">
          <p class="mono req-group-title">sent again · {props.call.retries.length}</p>
          <table class="ptable">
            <thead>
              <tr>
                <th class="num">attempt</th>
                <th>code</th>
                <th class="num">status</th>
                <th
                  class="num"
                  title="How long the provider asked to wait, in milliseconds. Recorded as retryAfterMs."
                >
                  asked to wait
                </th>
                <th
                  class="num"
                  title="How long Whorl waited, in milliseconds. Recorded as delayMs."
                >
                  waited
                </th>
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

      <Fold title={`events of this step · ${props.call.events.length}`}>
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
      </Fold>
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

/**
 * One line on what a section holds, for its row while it is shut. It says what
 * the row above does not, such as how the call's cost splits.
 */
export function callSectionSummary(
  call: Call,
  section: CallSection,
  given: {
    /** The model's answer in words, for the Response row. */
    readonly answer: string
    readonly previous: StepRef | undefined
    /** Whether the step's request, built again, has the hash the record gives. Undefined until checked. */
    readonly check: StepVerification['status'] | undefined
  },
): string {
  if (section === 'request') {
    if (call.request === undefined) return 'not sent'
    const parts = ['what the model received']
    if (call.renderedBytes !== undefined) parts.push(formatExactBytes(call.renderedBytes))
    if (given.check === 'mismatch') parts.push('▲ may differ from what was sent')
    return parts.join(' · ')
  }
  if (section === 'response') {
    if (call.response === undefined) return 'nothing came back yet'
    if (call.failure !== undefined) {
      return [
        call.abandoned === true ? 'the process died before an answer was recorded' : 'failed',
        call.failure.code ?? '',
        call.failure.message ?? '',
      ]
        .filter((part) => part !== '')
        .join(' · ')
    }
    const parts = [
      given.answer === '' ? `stopped at ${call.stopReason ?? 'the end'}` : given.answer,
    ]
    if (call.guardrails.length > 0) {
      parts.push(
        call.guardrails.length === 1
          ? 'one check read it'
          : `${call.guardrails.length} checks read it`,
      )
    }
    return parts.join(' · ')
  }
  if (section === 'usage') {
    const parts: string[] = []
    const cost = call.priced?.cost
    if (cost?.state === 'priced') {
      const { input, cacheRead = 0, cacheWrite = 0, output } = cost.breakdown
      const money = (amount: number) => formatMoney(amount, cost.currency)
      parts.push(
        `cost ${money(cost.amount)}, ${money(input + cacheRead + cacheWrite)} for input and ${money(output)} for output`,
      )
    } else if (cost?.state === 'unpriced') parts.push(`no price: ${cost.reason}`)
    const usage = call.usage
    if (usage === undefined) {
      if (call.response !== undefined) parts.push('the provider reported no tokens')
    } else if (usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0) {
      parts.push(
        `${formatShare(usage.cacheReadTokens, inputTotal(usage))} of the input came from the cache`,
      )
    }
    const first = call.phases.find((phase) => phase.kind === 'first-token')
    if (first !== undefined) parts.push(`first token after ${formatTook(first.ms)}`)
    if (call.retries.length > 0) {
      parts.push(
        `sent again ${call.retries.length === 1 ? 'once' : `${call.retries.length} times`} (${call.retries.map((retry) => retry.code ?? '?').join(', ')})`,
      )
    }
    return parts.join(' · ')
  }
  return given.previous === undefined
    ? 'the first request here, nothing to compare'
    : `compared with ${given.previous.label}`
}

/** The body of one section of a model call. */
export function CallSectionBody(props: {
  readonly section: CallSection
  readonly conversationId: string
  readonly call: Call
  /** "run 2", in the conversation's own numbering. */
  readonly runLabel: string
  /** The events of the path on screen. */
  readonly events: readonly TimelineEvent[]
  readonly tree: ConversationTreeView
  readonly timeline: ConversationTimeline
  readonly answers: RunAnswers
  /** The step the last section compares with. */
  readonly previous: StepRef | undefined
  readonly onInspect: (thing: Thing) => void
}) {
  const here = (): StepRef => ({
    runId: props.call.runId,
    stepIndex: props.call.stepIndex,
    label: `${props.runLabel} · step ${props.call.stepIndex}`,
  })
  return (
    <Switch>
      <Match when={props.section === 'request'}>
        <RequestTab
          conversationId={props.conversationId}
          runId={props.call.runId}
          stepIndex={props.call.stepIndex}
          request={props.answers.request}
          loading={props.answers.requestLoading}
          error={props.answers.requestError}
          context={contextBefore(props.events, props.call, props.tree.nodes)}
          slots={props.answers.slots?.steps.find((step) => step.stepIndex === props.call.stepIndex)}
          nodes={props.tree.nodes}
          onInspect={props.onInspect}
        />
      </Match>
      <Match when={props.section === 'response'}>
        <ResponseTab
          call={props.call}
          tree={props.tree}
          conversationId={props.conversationId}
          onInspect={props.onInspect}
        />
      </Match>
      <Match when={props.section === 'usage'}>
        <div class="tab-body">
          <Usage call={props.call} timeline={props.timeline} />
          <Timing call={props.call} />
          <CliFoot
            command={`whorl runs trace ${props.call.runId} --step ${props.call.stepIndex} --conversation ${props.conversationId}`}
          />
        </div>
      </Match>
      <Match when={props.section === 'diff'}>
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
  )
}
