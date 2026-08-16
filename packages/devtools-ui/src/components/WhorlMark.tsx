/** The whorl spiral — same path as the favicon, as inline SVG so it can be sized and colored inline. */
export function WhorlMark(props: { readonly class?: string }) {
  return (
    <svg
      class={props.class}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <path d="M16 5a11 11 0 1 1 8.4 3.9" />
    </svg>
  )
}
