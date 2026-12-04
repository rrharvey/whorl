/**
 * The parts every side panel is built from: the head with its close and
 * maximize buttons, the strip of headline figures, the tab row, and the foot
 * that names the command line for the same data.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { ConversationTreeView, HostRecord } from '@rrharvey/whorl-devtools'
import { createMemo, For, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { asJson, type ChatToolCall } from '../chat.js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { ContentParts } from '../components/ContentParts.jsx'
import { CopyButton } from '../components/CopyButton.jsx'
import { JsonView } from '../components/JsonView.jsx'
import { formatCost } from '../format.js'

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

export function toolWord(call: ChatToolCall): string {
  if (call.status === 'open') return 'open'
  if (call.status === 'completed') return call.isError ? 'error result' : 'ok'
  return call.status
}

export function toolBadge(call: ChatToolCall): string {
  if (call.status === 'open') return 'muted'
  return call.status === 'completed' && !call.isError ? 'ok' : 'error'
}

/** How the panel is sized and closed. The workspace owns both, so they outlive the panel. */
export interface PanelFrame {
  readonly maximized: boolean
  readonly onMaximize: () => void
  readonly onClose: () => void
}

/** The top of a panel: what kind of thing is open, its name, and where it sits. */
export function PanelHead(props: {
  readonly kind: string
  readonly title: string
  readonly hint?: string | undefined
  readonly frame: PanelFrame
}) {
  return (
    <header class="insp-head">
      <div class="insp-title">
        <p class="micro-label">{props.kind}</p>
        <p class="detail-type mono">{props.title}</p>
        <Show when={props.hint}>
          <p class="rail-hint mono">{props.hint}</p>
        </Show>
      </div>
      <button
        type="button"
        class="ghost-button"
        aria-pressed={props.frame.maximized}
        title={
          props.frame.maximized
            ? 'Put the chat back beside the panel'
            : 'Give the panel the full width'
        }
        onClick={() => props.frame.onMaximize()}
      >
        {props.frame.maximized ? 'restore' : 'maximize'}
      </button>
      <button type="button" class="ghost-button" onClick={() => props.frame.onClose()}>
        close
      </button>
    </header>
  )
}

/** One headline figure: the value, with the field it came from under it. */
export interface StripCell {
  readonly label: string
  readonly value: string
  /** A plain sentence on what the figure is, for the hover. */
  readonly hint?: string
  /** Draws the value as trouble. */
  readonly bad?: boolean
}

/** The row of headline figures under a panel's head, the same on every tab. */
export function Strip(props: { readonly cells: readonly StripCell[] }) {
  return (
    <div class="strip">
      <For each={props.cells}>
        {(cell) => (
          <div class="strip-cell" title={cell.hint}>
            <span class="strip-value mono" classList={{ bad: cell.bad === true }}>
              {cell.value}
            </span>
            <span class="strip-label mono">{cell.label}</span>
          </div>
        )}
      </For>
    </div>
  )
}

export interface PanelTab<Id extends string = string> {
  readonly id: Id
  readonly label: string
}

/**
 * The tab row of a panel. Each tab shows its number, because the number keys
 * switch tabs: `1` opens the first, `2` the second.
 */
export function PanelTabs<Id extends string>(props: {
  readonly tabs: readonly PanelTab<Id>[]
  readonly active: Id
  readonly onSelect: (id: Id) => void
}) {
  return (
    <div class="ptabs" role="tablist">
      <For each={props.tabs}>
        {(tab, at) => (
          <button
            type="button"
            role="tab"
            class="ptab"
            classList={{ active: props.active === tab.id }}
            aria-selected={props.active === tab.id}
            onClick={() => props.onSelect(tab.id)}
          >
            <span class="ptab-key" aria-hidden="true">
              {at() + 1}
            </span>
            {tab.label}
          </button>
        )}
      </For>
    </div>
  )
}

/** A line across the top of a tab that the reader must not miss. */
export function Callout(props: {
  readonly kind: 'warn' | 'bad' | 'note'
  readonly children: JSX.Element
}) {
  return <div class={`callout callout-${props.kind}`}>{props.children}</div>
}

/** The command that prints the same data as the tab above it. */
export function CliFoot(props: { readonly command: string }) {
  return (
    <div class="cli-foot">
      <code class="mono">{props.command}</code>
      <CopyButton text={props.command} label="Copy the command" />
    </div>
  )
}

/** A block of exact text: every space and line break as recorded. */
export function Exact(props: { readonly text: string; readonly class?: string }) {
  return <pre class={`exact mono ${props.class ?? ''}`}>{props.text}</pre>
}
