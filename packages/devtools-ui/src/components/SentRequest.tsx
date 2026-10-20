/**
 * The request body a model call sent, as the log recorded it.
 *
 * A body small enough to ride in its event is shown at once. A larger one lives
 * in the conversation's blob store and is fetched when this is first drawn.
 * Images in the body are shown as pictures below the text, because their base64
 * is most of the bytes and unreadable.
 */

import { createMemo, createResource, For, Match, Show, Switch } from 'solid-js'
import { fetchBlobText, type Scope } from '../api.js'
import { formatBytes } from '../format.js'
import type { SentBody } from '../folds.js'
import { readableBody } from '../request-body.js'
import { errorMessage, Notice } from './Notice.jsx'

export function SentRequest(props: { readonly scope: Scope; readonly body: SentBody }) {
  const [fetched] = createResource(
    () => (props.body.kind === 'blob' ? props.body : undefined),
    (blob) => fetchBlobText(props.scope, blob.uri),
  )
  const text = () => (props.body.kind === 'text' ? props.body.text : fetched())
  const readable = createMemo(() => {
    const body = text()
    if (body === undefined) return undefined
    return props.body.mediaType === 'application/json'
      ? readableBody(body)
      : { text: body, images: [] }
  })

  return (
    <Switch>
      <Match when={fetched.error}>
        <Notice>The request body could not be read: {errorMessage(fetched.error)}</Notice>
      </Match>
      <Match when={readable()} keyed>
        {(body) => (
          <>
            <div class="ctx-msg">
              <span class="ctx-role micro-label">request</span>
              <p class="ctx-text ctx-pre mono">{body.text}</p>
            </div>
            <For each={body.images}>
              {(image, index) => (
                <figure class="req-image">
                  <img
                    src={`data:${image.mediaType};base64,${image.data}`}
                    alt={`Image ${index() + 1} sent with the request`}
                  />
                  <figcaption class="micro-label">
                    image {index() + 1} · {image.mediaType} · {formatBytes(image.bytes)}
                  </figcaption>
                </figure>
              )}
            </For>
          </>
        )}
      </Match>
      <Match when={props.body.kind === 'blob'}>
        <Show when={props.body.kind === 'blob' ? props.body.bytes : undefined} keyed>
          {(bytes) => <p class="rail-hint">Reading the request body ({formatBytes(bytes)})…</p>}
        </Show>
      </Match>
    </Switch>
  )
}
