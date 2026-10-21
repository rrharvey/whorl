/**
 * A JSON body the log recorded: the request a model call sent, the response it
 * got back, or the detail a tool kept beside its result.
 *
 * A body small enough to ride in its event is shown at once. A larger one lives
 * in the conversation's blob store and is fetched when this is first drawn.
 * Images in the body are shown as pictures below the text, because their base64
 * is most of the bytes and unreadable.
 *
 * `label` names the body, such as `request` or `response`. It heads the text and
 * says which body a failed or slow read was for.
 */

import { createMemo, createResource, For, Match, Show, Switch } from 'solid-js'
import { fetchBlobText, type Scope } from '../api.js'
import { formatBytes } from '../format.js'
import type { LoggedBody } from '../folds.js'
import { readableBody } from '../request-body.js'
import { errorMessage, Notice } from './Notice.jsx'

export function RecordedBody(props: {
  readonly scope: Scope
  readonly body: LoggedBody
  readonly label: string
}) {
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
        <Notice>
          The {props.label} body could not be read: {errorMessage(fetched.error)}
        </Notice>
      </Match>
      <Match when={readable()} keyed>
        {(body) => (
          <>
            <div class="ctx-msg">
              <span class="ctx-role micro-label">{props.label}</span>
              <p class="ctx-text ctx-pre mono">{body.text}</p>
            </div>
            <For each={body.images}>
              {(image, index) => (
                <figure class="req-image">
                  <img
                    src={`data:${image.mediaType};base64,${image.data}`}
                    alt={`Image ${index() + 1} in the ${props.label}`}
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
          {(bytes) => (
            <p class="rail-hint">
              Reading the {props.label} body ({formatBytes(bytes)})…
            </p>
          )}
        </Show>
      </Match>
    </Switch>
  )
}
