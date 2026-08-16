import type { JSX } from 'solid-js'

/**
 * Small status label. `kind` picks the color: the four verification
 * statuses (`match`, `mismatch`, `unavailable`, `unsupported-version`) map
 * directly, plus the generic `ok`, `error`, and `muted`.
 */
export function Badge(props: { readonly kind: string; readonly children: JSX.Element }) {
  return <span class={`badge badge-${props.kind}`}>{props.children}</span>
}

/** Which badge color a run outcome gets: green when done, red when broken, grey when still open. */
export function outcomeKind(outcome: string): string {
  if (outcome === 'completed') return 'ok'
  if (outcome === 'unfinished') return 'muted'
  return 'error'
}
