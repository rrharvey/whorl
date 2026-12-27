/** The filters over the event stream, each with how many events it would show. */

import { For } from 'solid-js'
import { formatInt } from '../format.js'
import { LENSES, type LensId } from '../lenses.js'

export function LensBar(props: {
  readonly on: ReadonlySet<LensId>
  readonly counts: Readonly<Record<LensId, number>>
  /** How many events the path holds. */
  readonly total: number
  readonly onToggle: (id: LensId) => void
  /** Turns every filter off. */
  readonly onClear: () => void
}) {
  return (
    <div class="lenses" role="group" aria-label="Events to show">
      <span class="lens-lead">show</span>
      <button
        type="button"
        class="lens"
        classList={{ on: props.on.size === 0 }}
        aria-pressed={props.on.size === 0}
        onClick={() => props.onClear()}
      >
        everything <span class="lens-count">{formatInt(props.total)}</span>
      </button>
      <For each={LENSES}>
        {(lens) => (
          <button
            type="button"
            class="lens"
            classList={{ on: props.on.has(lens.id) }}
            aria-pressed={props.on.has(lens.id)}
            title={lens.hint}
            onClick={() => props.onToggle(lens.id)}
          >
            {lens.label} <span class="lens-count">{formatInt(props.counts[lens.id])}</span>
          </button>
        )}
      </For>
    </div>
  )
}
