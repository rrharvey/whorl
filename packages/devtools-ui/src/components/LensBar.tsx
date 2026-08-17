/**
 * The row of lenses over the event stream. Each one lights the rows of one
 * kind of work and dims the rest.
 *
 * `wide` sits at the end, apart and drawn differently, because it is not one
 * of them: it picks out nothing by itself, and only changes how much the
 * lenses already lit take in. With none lit there is nothing for it to change,
 * so it is dead until one is.
 */

import { For } from 'solid-js'
import { LENSES, type LensId } from '../lenses.js'

export function LensBar(props: {
  readonly on: ReadonlySet<LensId>
  readonly wide: boolean
  readonly counts: Readonly<Record<LensId, number>>
  readonly onToggle: (id: LensId) => void
  readonly onWide: (wide: boolean) => void
}) {
  return (
    <div class="lenses">
      <For each={LENSES}>
        {(lens) => (
          <button
            type="button"
            class="lens"
            classList={{ on: props.on.has(lens.id) }}
            aria-pressed={props.on.has(lens.id)}
            onClick={() => props.onToggle(lens.id)}
          >
            {lens.label}
            <span class="lens-count mono">{props.counts[lens.id]}</span>
          </button>
        )}
      </For>
      <button
        type="button"
        class="lens lens-wide"
        classList={{ on: props.wide }}
        aria-pressed={props.wide}
        disabled={props.on.size === 0}
        onClick={() => props.onWide(!props.wide)}
      >
        wide
      </button>
    </div>
  )
}
