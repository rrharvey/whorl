/**
 * One recorded text, such as a tool call's arguments or its result: a heading
 * that says what it is, its size, a copy button, and the text once.
 *
 * JSON is laid out to read. A switch shows it exactly as recorded, and the
 * copy button always copies the exact text. Laying out changes only the space
 * between the parts of the JSON, so the two hold the same characters.
 *
 * The heading opens and shuts it. It starts shut, with one line of the text
 * beside the heading, so a long result does not push away the rows after it.
 * `startOpen` is for the one text a reader opened the section to read.
 *
 * Everything here is model and tool output. It enters the DOM as text nodes
 * only, never through `innerHTML`.
 */

import type { ContentSummary } from '../../../dist/advanced.js'
import { createMemo, createSignal, For, Show, type JSX } from 'solid-js'
import { formatExactBytes } from '../format.js'
import { layOutJson } from '../json-layout.js'
import { ContentParts } from './ContentParts.jsx'
import { CopyButton } from './CopyButton.jsx'

/** Above this many characters, coloring would make too many elements for the page to stay quick. */
const COLOR_LIMIT = 300_000

/** How much of the text the one line of a shut payload is cut from. */
const PREVIEW_CHARS = 300

/** The text of a part the record holds inline. */
function inlineOf(part: ContentSummary): string | undefined {
  return part.kind === 'inline' ? part.text : undefined
}

function Part(props: {
  readonly part: ContentSummary
  readonly label: string
  readonly hint?: string | undefined
  readonly startOpen: boolean
  readonly action?: JSX.Element
}) {
  const [exact, setExact] = createSignal(false)
  // Only the first value counts. After that the reader opens and shuts it.
  const [open, setOpen] = createSignal(props.startOpen)
  const text = () => inlineOf(props.part)
  const pieces = createMemo(() => {
    const found = text()
    const laid = found === undefined ? undefined : layOutJson(found)
    if (laid === undefined || (found?.length ?? 0) <= COLOR_LIMIT) return laid
    return [{ kind: 'space' as const, text: laid.map((piece) => piece.text).join('') }]
  })
  return (
    <div class="payload">
      <div class="payload-head">
        <button
          type="button"
          class="payload-label"
          aria-expanded={open()}
          onClick={() => setOpen((was) => !was)}
        >
          <span class="ol-caret" aria-hidden="true">
            {open() ? '▾' : '▸'}
          </span>
          {props.label}
        </button>
        <Show when={open() ? undefined : text()} keyed>
          {(words) => (
            <span class="payload-preview">
              {words.slice(0, PREVIEW_CHARS).replaceAll(/\s+/g, ' ')}
            </span>
          )}
        </Show>
        <Show when={open() ? props.hint : undefined} keyed>
          {(hint) => <span class="payload-hint">{hint}</span>}
        </Show>
        <Show when={open() && pieces() !== undefined}>
          <span class="seg" role="group" aria-label={`How the ${props.label} is shown`}>
            <button type="button" classList={{ on: !exact() }} onClick={() => setExact(false)}>
              formatted
            </button>
            <button
              type="button"
              classList={{ on: exact() }}
              title="Every space and line break as recorded"
              onClick={() => setExact(true)}
            >
              exact
            </button>
          </span>
        </Show>
        {props.action}
        <span class="payload-size mono">{formatExactBytes(props.part.bytes)}</span>
        <Show when={text()} keyed>
          {(words) => (
            <CopyButton text={words} label={`Copy the ${props.label}, exactly as recorded`} />
          )}
        </Show>
      </div>
      <Show when={open()}>
        <Show when={text() !== undefined} fallback={<ContentParts parts={[props.part]} />}>
          <pre class="exact mono">
            <Show when={exact() ? undefined : pieces()} keyed fallback={text()}>
              {(found) => (
                <For each={found}>
                  {(piece) =>
                    piece.kind === 'space' ? (
                      <>{piece.text}</>
                    ) : (
                      <span class={`json-${piece.kind}`}>{piece.text}</span>
                    )
                  }
                </For>
              )}
            </Show>
          </pre>
        </Show>
      </Show>
    </div>
  )
}

export function Payload(props: {
  readonly parts: readonly ContentSummary[]
  readonly label: string
  /** A few words on who read or wrote the text. */
  readonly hint?: string
  /** Starts open, for the one text a reader came to read. */
  readonly startOpen?: boolean
  /** A control beside the heading, such as a link to the thing the text belongs to. */
  readonly action?: JSX.Element
}) {
  // Parts are never joined, because the separator a join would add was never recorded.
  return (
    <For each={props.parts}>
      {(part, at) => (
        <Part
          part={part}
          label={
            props.parts.length === 1
              ? props.label
              : `${props.label} · part ${at() + 1} of ${props.parts.length}`
          }
          hint={at() === 0 ? props.hint : undefined}
          startOpen={props.startOpen === true}
          action={props.action}
        />
      )}
    </For>
  )
}
