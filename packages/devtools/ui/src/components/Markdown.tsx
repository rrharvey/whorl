/**
 * Draws Markdown as elements: one element per parsed block, and every word in
 * a text node. Nothing here sets `innerHTML`, so a model's reply cannot add
 * markup to the page.
 */

import { createMemo, For, Match, Show, Switch } from 'solid-js'
import type { JSX } from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { parseMarkdown, type Block, type Inline } from '../markdown.js'

function Inlines(props: { readonly nodes: readonly Inline[] }): JSX.Element {
  return (
    <For each={props.nodes}>
      {(node) => {
        switch (node.kind) {
          case 'text': {
            return node.text
          }
          case 'code': {
            return <code>{node.text}</code>
          }
          case 'strong': {
            return (
              <strong>
                <Inlines nodes={node.children} />
              </strong>
            )
          }
          case 'em': {
            return (
              <em>
                <Inlines nodes={node.children} />
              </em>
            )
          }
          case 'link': {
            return (
              <a href={node.href} target="_blank" rel="noreferrer noopener">
                <Inlines nodes={node.children} />
              </a>
            )
          }
          default: {
            return <br />
          }
        }
      }}
    </For>
  )
}

function Blocks(props: { readonly blocks: readonly Block[] }): JSX.Element {
  return (
    <For each={props.blocks}>
      {(block) => (
        <Switch>
          <Match when={block.kind === 'heading' ? block : undefined} keyed>
            {(heading) => (
              <Dynamic component={`h${Math.min(6, Math.max(1, heading.level))}`}>
                <Inlines nodes={heading.children} />
              </Dynamic>
            )}
          </Match>
          <Match when={block.kind === 'paragraph' ? block : undefined} keyed>
            {(paragraph) => (
              <p>
                <Inlines nodes={paragraph.children} />
              </p>
            )}
          </Match>
          <Match when={block.kind === 'code' ? block : undefined} keyed>
            {(code) => (
              <pre class="md-code" data-lang={code.lang}>
                <code>{code.text}</code>
              </pre>
            )}
          </Match>
          <Match when={block.kind === 'quote' ? block : undefined} keyed>
            {(quote) => (
              <blockquote>
                <Blocks blocks={quote.blocks} />
              </blockquote>
            )}
          </Match>
          <Match when={block.kind === 'list' ? block : undefined} keyed>
            {(list) => (
              <Dynamic component={list.ordered ? 'ol' : 'ul'} start={list.start}>
                <For each={list.items}>
                  {(item) => (
                    <li classList={{ 'md-task': item.checked !== undefined }}>
                      <Show when={item.checked !== undefined}>
                        <input type="checkbox" checked={item.checked === true} disabled />
                      </Show>
                      <Blocks blocks={item.blocks} />
                    </li>
                  )}
                </For>
              </Dynamic>
            )}
          </Match>
          <Match when={block.kind === 'table' ? block : undefined} keyed>
            {(table) => (
              <div class="md-table">
                <table>
                  <thead>
                    <tr>
                      <For each={table.head}>
                        {(cell) => (
                          <th>
                            <Inlines nodes={cell} />
                          </th>
                        )}
                      </For>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={table.rows}>
                      {(row) => (
                        <tr>
                          <For each={row}>
                            {(cell) => (
                              <td>
                                <Inlines nodes={cell} />
                              </td>
                            )}
                          </For>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </div>
            )}
          </Match>
          <Match when={block.kind === 'rule'}>
            <hr />
          </Match>
        </Switch>
      )}
    </For>
  )
}

export function Markdown(props: { readonly source: string }) {
  const blocks = createMemo(() => parseMarkdown(props.source))
  return (
    <div class="md">
      <Blocks blocks={blocks()} />
    </div>
  )
}
