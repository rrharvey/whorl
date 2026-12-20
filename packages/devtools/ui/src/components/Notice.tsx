import type { JSX } from 'solid-js'

/** A quiet message block for errors, empty states, and "not configured". */
export function Notice(props: { readonly children: JSX.Element }) {
  return <p class="notice">{props.children}</p>
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
