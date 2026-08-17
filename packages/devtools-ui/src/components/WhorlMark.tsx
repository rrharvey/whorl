/**
 * The whorl, inline so it can be sized and take its colour from the text
 * around it.
 *
 * Give it a `label` where the mark stands on its own and a screen reader has
 * nothing else to go on. Leave it off where the word "whorl" is right beside
 * it, or the same thing gets read out twice.
 */

import { Show } from 'solid-js'
import { WHORL_PATH } from '../whorl-path.js'

export function WhorlMark(props: { readonly class?: string; readonly label?: string }) {
  return (
    <svg
      class={props.class}
      viewBox="0 0 300 300"
      fill="currentColor"
      role={props.label === undefined ? undefined : 'img'}
      aria-hidden={props.label === undefined ? 'true' : undefined}
    >
      <Show when={props.label} keyed>
        {(label) => <title>{label}</title>}
      </Show>
      <path d={WHORL_PATH} />
    </svg>
  )
}
