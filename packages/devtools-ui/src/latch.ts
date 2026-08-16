import type { Accessor } from 'solid-js'
import { createEffect, createSignal } from 'solid-js'

/**
 * An accessor that flips to `true` the first time `cond` is true and stays
 * there. Used as a `createResource` source so a tab's data is fetched on
 * first visit and kept — not refetched — when the user flips away and back.
 */
export function latchTrue(cond: () => boolean): Accessor<true | undefined> {
  const [on, setOn] = createSignal<true | undefined>(undefined)
  createEffect(() => {
    if (cond()) setOn(true)
  })
  return on
}
