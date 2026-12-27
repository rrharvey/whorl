/**
 * Syntax-colored JSON, rendered as plain text nodes only. Payloads are
 * model/tool output — never insert them through `innerHTML` (Solid exposes
 * such a prop; it is off-limits for any interpolated data in this package).
 * The indentation lives in the text itself, so a selection copy-pastes as
 * valid JSON.
 */

import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js'

// Above this many stringified characters, coloring would create too many
// DOM nodes to stay responsive, so the payload renders as one plain block.
const COLOR_LIMIT = 300_000

const asArray = (value: unknown): readonly unknown[] | undefined =>
  Array.isArray(value) ? value : undefined

const asObject = (value: unknown): readonly (readonly [string, unknown])[] | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.entries(value)
    : undefined

const under = (path: string | undefined, key: string): string =>
  path === undefined || path === '' ? key : `${path}.${key}`

/** What a field means, looked up by its path from the top, such as `usage.normalized`. */
export type JsonHint = (path: string, value: unknown) => string | undefined

function JsonNode(props: {
  readonly value: unknown
  readonly depth: number
  /** The path to this value. Empty at the top. */
  readonly path?: string | undefined
  readonly hint?: JsonHint | undefined
}) {
  const innerPad = () => '\n' + '  '.repeat(props.depth + 1)
  const closePad = () => '\n' + '  '.repeat(props.depth)
  return (
    <Switch fallback={<span class="json-null">{String(props.value)}</span>}>
      <Match when={typeof props.value === 'string'}>
        <span class="json-str">{JSON.stringify(props.value)}</span>
      </Match>
      <Match when={typeof props.value === 'number'}>
        <span class="json-num">{String(props.value)}</span>
      </Match>
      <Match when={typeof props.value === 'boolean'}>
        <span class="json-bool">{String(props.value)}</span>
      </Match>
      <Match when={asArray(props.value)} keyed>
        {(items) => (
          <Show when={items.length > 0} fallback={<span class="json-punct">[]</span>}>
            <span class="json-punct">[</span>
            <For each={items}>
              {(item, index) => (
                <>
                  {innerPad()}
                  <JsonNode value={item} depth={props.depth + 1} />
                  <Show when={index() < items.length - 1}>
                    <span class="json-punct">,</span>
                  </Show>
                </>
              )}
            </For>
            {closePad()}
            <span class="json-punct">]</span>
          </Show>
        )}
      </Match>
      <Match when={asObject(props.value)} keyed>
        {(entries) => (
          <Show when={entries.length > 0} fallback={<span class="json-punct">{'{}'}</span>}>
            <span class="json-punct">{'{'}</span>
            <For each={entries}>
              {([key, value], index) => (
                <>
                  {innerPad()}
                  <span
                    class="json-key"
                    classList={{
                      'json-hinted': props.hint?.(under(props.path, key), value) !== undefined,
                    }}
                    title={props.hint?.(under(props.path, key), value)}
                  >
                    {JSON.stringify(key)}
                  </span>
                  <span class="json-punct">: </span>
                  <JsonNode
                    value={value}
                    depth={props.depth + 1}
                    path={under(props.path, key)}
                    hint={props.hint}
                  />
                  <Show when={index() < entries.length - 1}>
                    <span class="json-punct">,</span>
                  </Show>
                </>
              )}
            </For>
            {closePad()}
            <span class="json-punct">{'}'}</span>
          </Show>
        )}
      </Match>
    </Switch>
  )
}

export function JsonView(props: {
  readonly value: unknown
  /** What the toolbar calls the value. An event's own payload is the usual one. */
  readonly label?: string
  /** What each field means, for the hover on its name. */
  readonly hint?: JsonHint
}) {
  const text = createMemo(() => JSON.stringify(props.value, undefined, 2) ?? 'undefined')
  const [copied, setCopied] = createSignal(false)
  const copy = () => {
    void (async () => {
      await navigator.clipboard.writeText(text())
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })()
  }
  return (
    <div class="json-view">
      <div class="json-toolbar">
        <span class="micro-label">{props.label ?? 'payload'}</span>
        <button type="button" class="ghost-button" onClick={copy}>
          {copied() ? 'Copied' : 'Copy'}
        </button>
      </div>
      <Show when={text().length <= COLOR_LIMIT} fallback={<pre class="json-body">{text()}</pre>}>
        <pre class="json-body">
          <JsonNode value={props.value} depth={0} hint={props.hint} />
        </pre>
      </Show>
    </div>
  )
}
