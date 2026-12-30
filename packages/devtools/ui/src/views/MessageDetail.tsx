/**
 * One message, opened in place in the chat: what `message.appended` recorded,
 * its parts exactly as recorded, and where it sits on the path on screen.
 *
 * Each part is shown apart with its own size and tags, because joining parts
 * would add a separator that was never recorded. A reply that kept the model's
 * reasoning shows that too, tagged as the record tags it.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { ConversationTreeView, TimelineEvent } from '../../../dist/advanced.js'
import { createMemo, For, Show } from 'solid-js'
import type { ChatItem, Thing } from '../chat.js'
import { branchReason, forksAhead } from '../detail-rows.js'
import { positionUpTo } from '../folds.js'
import { formatExactBytes } from '../format.js'
import type { StreamItem } from '../stream.js'
import { JsonView } from '../components/JsonView.jsx'
import { Payload } from '../components/Payload.jsx'
import { ExactParts } from './pieces.jsx'
import { Fact, Section } from './RunSections.jsx'

type MessageItem = Extract<ChatItem<TimelineEvent>, { kind: 'message' }>

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return {}
  const found: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) found[key] = entry
  return found
}

/**
 * Each stretch of messages a summary stands in for, by the summary's node id,
 * read off the conversation's `context.compacted` events.
 */
export function substitutionsOf(
  events: readonly TimelineEvent[],
): ReadonlyMap<
  string,
  { readonly fromNodeId: string; readonly toNodeId: string; readonly runId?: string }
> {
  const found = new Map<
    string,
    { readonly fromNodeId: string; readonly toNodeId: string; readonly runId?: string }
  >()
  for (const event of events) {
    if (event.type !== 'context.compacted') continue
    const payload = fields(event.payload)
    const runId = payload['runId']
    const recorded = payload['substitutions']
    if (!Array.isArray(recorded)) continue
    for (const entry of recorded) {
      const { fromNodeId, toNodeId, summaryNodeId } = fields(entry)
      if (
        typeof fromNodeId !== 'string' ||
        typeof toNodeId !== 'string' ||
        typeof summaryNodeId !== 'string'
      ) {
        continue
      }
      found.set(summaryNodeId, {
        fromNodeId,
        toNodeId,
        ...(typeof runId === 'string' ? { runId } : {}),
      })
    }
  }
  return found
}

export function MessageDetail(props: {
  readonly item: MessageItem
  /** The events of the path on screen. */
  readonly events: readonly TimelineEvent[]
  readonly items: readonly StreamItem<TimelineEvent>[]
  readonly tree: ConversationTreeView
  readonly onInspect: (thing: Thing) => void
  readonly onShowEvents: (thing: Thing) => void
}) {
  const node = () => props.item.node
  const event = () => props.events[props.item.index]
  /** The `message.appended` payload as recorded, for the fields the tree view leaves out. */
  const recorded = (): Record<string, unknown> => {
    const payload = event()?.payload
    return typeof payload === 'object' && payload !== null
      ? Object.fromEntries(Object.entries(payload))
      : {}
  }
  const position = createMemo(() => {
    const at = event()
    return positionUpTo(
      props.events,
      props.item.index,
      props.tree.nodes,
      at === undefined ? undefined : branchReason(props.items, at),
      at === undefined ? 0 : forksAhead(props.items, at),
    )
  })
  const bytes = () => node().parts.reduce((sum, part) => sum + part.bytes, 0)
  const standsIn = () => substitutionsOf(props.events).get(node().nodeId)
  return (
    <div class="msg-detail">
      <Show when={standsIn()} keyed>
        {(stretch) => (
          <p class="req-deviation mono">
            <span class="mark mark-dev">summary</span> stands in for {stretch.fromNodeId} to{' '}
            {stretch.toNodeId}
            <Show when={stretch.runId} keyed>
              {(runId) => (
                <>
                  {' '}
                  · written by{' '}
                  <button
                    type="button"
                    class="link-button mono"
                    onClick={() => props.onInspect({ kind: 'run', runId })}
                  >
                    the compaction run
                  </button>
                </>
              )}
            </Show>
          </p>
        )}
      </Show>
      <Section title="this message">
        <Fact field="nodeId">{node().nodeId}</Fact>
        <Show when={node().parentNodeId} keyed>
          {(parent) => (
            <Fact field="parentNodeId" hint="The message this one follows.">
              {parent}
            </Fact>
          )}
        </Show>
        <Fact label="role">{node().role}</Fact>
        <Show when={node().toolCallId} keyed>
          {(toolCallId) => (
            <Fact field="toolCallId" hint="The call this message answers.">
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
        <Show when={node().ts !== undefined}>
          <Fact field="ts">{new Date(node().ts ?? 0).toISOString()}</Fact>
        </Show>
        <Fact field="interrupted" hint="The message was cut off part-way.">
          {String(node().interrupted)}
        </Fact>
        <Fact label="bytes" hint="The size of the message's parts, summed.">
          {formatExactBytes(bytes())}
        </Fact>
        <Show when={node().skill} keyed>
          {(skill) => (
            <Fact
              field="skill"
              hint="The skill the person called with this message. The message's text is its arguments."
            >
              {skill.name} · {skill.version}
            </Fact>
          )}
        </Show>
        <Show when={typeof recorded()['isError'] === 'boolean'}>
          <Fact field="isError" hint="Whether the tool result this message holds was a failure.">
            {String(recorded()['isError'])}
          </Fact>
        </Show>
        <Show when={recorded()['fromToolCall'] !== undefined}>
          <Fact field="fromToolCall" hint="The tool call whose ending wrote this message.">
            {JSON.stringify(recorded()['fromToolCall'])}
          </Fact>
        </Show>
        <Show when={event()} keyed>
          {(found) => (
            <>
              <Fact label="event" hint="The event that appended the message.">
                id {found.id} · seq {found.seq}
              </Fact>
              <JsonView value={found.envelope} label="who wrote it and under which rules" />
            </>
          )}
        </Show>
      </Section>
      <Section title="parts, exactly as recorded">
        <Show
          when={node().parts.length > 0}
          fallback={<p class="rail-hint">The message has no content parts.</p>}
        >
          <ExactParts parts={node().parts} />
        </Show>
        <Show when={node().reasoning} keyed>
          {(reasoning) => (
            <div class="blk-part">
              <p class="blk-part-meta mono">
                reasoning · kept to send back to {reasoning.provider}
              </p>
              <ExactParts parts={[reasoning.content]} />
            </div>
          )}
        </Show>
        <For each={node().toolCalls}>
          {(asked) => (
            <div class="blk-part">
              <p class="blk-part-meta mono">
                tool call · {asked.name} ·{' '}
                <button
                  type="button"
                  class="link-button mono"
                  onClick={() => props.onInspect({ kind: 'tool', toolCallId: asked.toolCallId })}
                >
                  {asked.toolCallId}
                </button>
              </p>
              <Payload parts={[asked.arguments]} label="arguments" />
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
      <div class="chat-links">
        <button
          type="button"
          class="link-button"
          onClick={() => props.onShowEvents({ kind: 'message', nodeId: node().nodeId })}
        >
          show events
        </button>
      </div>
    </div>
  )
}
