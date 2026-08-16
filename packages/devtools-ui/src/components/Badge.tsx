import type { JSX } from 'solid-js'

/**
 * Small status label. `kind` picks the color: the four verification
 * statuses (`match`, `mismatch`, `unavailable`, `unsupported-version`) map
 * directly, plus the generic `ok`, `error`, and `muted`.
 */
export function Badge(props: { readonly kind: string; readonly children: JSX.Element }) {
  return <span class={`badge badge-${props.kind}`}>{props.children}</span>
}
