/**
 * The parts the inspector's sections are built from: the strip of headline
 * figures, the callout, exact text, and the foot that names the command line
 * for the same data.
 *
 * Everything here is log content and reaches the DOM as text nodes only.
 */

import type { HostRecord } from '../../../dist/index.js'
import type { ContentSummary } from '../../../dist/advanced.js'
import { For, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import { Badge, outcomeKind } from '../components/Badge.jsx'
import { ContentParts } from '../components/ContentParts.jsx'
import { CopyButton } from '../components/CopyButton.jsx'
import { formatMoney, formatExactBytes } from '../format.js'

/** One line for an outside call: what it was, how it came out and what it cost. */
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
        <span class="mono dim">{formatMoney(props.record.costUsd ?? 0, 'USD')}</span>
      </Show>
    </button>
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

/** A row of headline figures. */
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

/** A line across the top of a section that the reader must not miss. */
export function Callout(props: {
  readonly kind: 'warn' | 'bad' | 'note'
  readonly children: JSX.Element
}) {
  return <div class={`callout callout-${props.kind}`}>{props.children}</div>
}

/** Facts most readers never need, shut until asked for. */
export function Fold(props: { readonly title: string; readonly children: JSX.Element }) {
  return (
    <details class="ctx-fold">
      <summary>{props.title}</summary>
      {props.children}
    </details>
  )
}

/** The command that prints the same data as the section above it. */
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

/**
 * Each part of a message apart, with its own size and tags. Inline text is
 * shown exactly as recorded. Parts are never joined, because the separator a
 * join would add was never recorded.
 */
export function ExactParts(props: { readonly parts: readonly ContentSummary[] }) {
  return (
    <For each={props.parts}>
      {(part, at) => (
        <div class="blk-part">
          <p class="blk-part-meta mono">
            part {at()} · {part.kind} · {part.mediaType} · {formatExactBytes(part.bytes)} · tags{' '}
            {part.tags.length === 0 ? 'none (restricted)' : part.tags.join(', ')}
          </p>
          <Show
            when={part.kind === 'inline' ? part : undefined}
            keyed
            fallback={<ContentParts parts={[part]} />}
          >
            {(inline) => <Exact text={inline.text} />}
          </Show>
        </div>
      )}
    </For>
  )
}
