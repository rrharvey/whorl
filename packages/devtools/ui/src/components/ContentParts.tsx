/**
 * Renders a node's content parts in full. Part text is model/tool output —
 * it enters the DOM as text nodes only, never through `innerHTML`.
 */

import type { ContentSummary, ConversationTreeView } from '../../../dist/advanced.js'
import { createSignal, For, Match, Show, Switch } from 'solid-js'
import { blobUrl } from '../api.js'
import { formatBytes } from '../format.js'
import { useBlobScope } from './blob-scope.js'
import { Badge } from './Badge.jsx'
import { Notice } from './Notice.jsx'

type InlinePart = Extract<ContentSummary, { kind: 'inline' }>
type RefPart = Extract<ContentSummary, { kind: 'ref' }>
type DroppedPart = Extract<ContentSummary, { kind: 'dropped' }>

const asInline = (part: ContentSummary): InlinePart | undefined =>
  part.kind === 'inline' ? part : undefined
const asRef = (part: ContentSummary): RefPart | undefined =>
  part.kind === 'ref' ? part : undefined
const asDropped = (part: ContentSummary): DroppedPart | undefined =>
  part.kind === 'dropped' ? part : undefined

const isFetchableUrl = (uri: string): boolean =>
  uri.startsWith('http://') || uri.startsWith('https://')

/** Image types every browser draws. Anything else gets a link instead of a picture. */
const DRAWN_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/**
 * A stored file the server can hand back: an image as a thumbnail, anything
 * else as a link that opens it. The server serves it sandboxed, so opening it
 * runs nothing.
 */
function StoredFile(props: { readonly part: RefPart }) {
  const scope = useBlobScope()
  const url = (): string | undefined =>
    scope === undefined || !props.part.uri.startsWith('blob:')
      ? undefined
      : blobUrl(scope, props.part.uri)
  const label = (): string => props.part.name ?? props.part.mediaType
  return (
    <Show when={url()} keyed fallback={<code class="mono">{props.part.uri}</code>}>
      {(href) => (
        <Show
          when={DRAWN_IMAGES.has(props.part.mediaType)}
          fallback={
            <a class="part-file" href={href} target="_blank" rel="noreferrer">
              {label()}
            </a>
          }
        >
          <a class="part-thumb" href={href} target="_blank" rel="noreferrer" title={label()}>
            <img src={href} alt={label()} loading="lazy" />
          </a>
        </Show>
      )}
    </Show>
  )
}

/**
 * A content part as an event payload holds it, read into the shape the views
 * draw. Anything that is not a content part reads as undefined.
 */
export function recordedPart(value: unknown): ContentSummary | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- an object, read field by field below
  const part = value as Record<string, unknown>
  const mediaType = typeof part['mediaType'] === 'string' ? part['mediaType'] : ''
  const bytes = typeof part['bytes'] === 'number' ? part['bytes'] : 0
  const hash = typeof part['hash'] === 'string' ? part['hash'] : ''
  const tags = Array.isArray(part['tags'])
    ? part['tags'].filter((tag): tag is string => typeof tag === 'string')
    : []
  if (part['kind'] === 'inline' && typeof part['data'] === 'string') {
    return { kind: 'inline', mediaType, bytes, hash, tags, text: part['data'] }
  }
  if (part['kind'] === 'ref' && typeof part['uri'] === 'string') {
    return {
      kind: 'ref',
      mediaType,
      bytes,
      hash,
      tags,
      uri: part['uri'],
      ...(typeof part['preview'] === 'string' ? { preview: part['preview'] } : {}),
    }
  }
  if (part['kind'] === 'dropped') return { kind: 'dropped', mediaType, bytes, hash, tags }
  return undefined
}

/** One line summarizing a node's content, for the tree's list pane. */
export function partPreview(parts: readonly ContentSummary[]): string {
  for (const part of parts) {
    if (part.kind === 'inline') return part.text
  }
  const first = parts[0]
  if (first === undefined) return ''
  return `[${first.kind} ${first.mediaType} · ${formatBytes(first.bytes)}]`
}

type CallSummary = NonNullable<ConversationTreeView['nodes'][number]['toolCalls']>[number]

/** One call as a line: the tool's name and its arguments as they were recorded. */
export function callPreview(call: CallSummary): string {
  return `calls ${call.name}(${partPreview([call.arguments])})`
}

/**
 * One line summarizing a message. A reply that only calls a tool has no parts, so its
 * line is its calls.
 */
export function nodePreview(node: ConversationTreeView['nodes'][number]): string {
  const text = partPreview(node.parts)
  if (text !== '' || node.toolCalls === undefined) return text
  return node.toolCalls.map(callPreview).join(', ')
}

function DroppedBody(props: { readonly part: DroppedPart }) {
  const [copied, setCopied] = createSignal(false)
  const copyHash = () => {
    void (async () => {
      await navigator.clipboard.writeText(props.part.hash)
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })()
  }
  return (
    <div class="part-dropped">
      <p class="part-note">Content was dropped — only its shape was recorded.</p>
      <p>
        <code class="mono" title={props.part.hash}>
          {props.part.hash.slice(0, 16)}…
        </code>{' '}
        <button type="button" class="ghost-button" onClick={copyHash}>
          {copied() ? 'Copied' : 'Copy hash'}
        </button>
      </p>
      <Show when={props.part.tags.length > 0}>
        <p class="chips">
          <For each={props.part.tags}>{(tag) => <span class="chip">{tag}</span>}</For>
        </p>
      </Show>
    </div>
  )
}

export function ContentParts(props: { readonly parts: readonly ContentSummary[] }) {
  return (
    <div class="parts">
      <Show when={props.parts.length === 0}>
        <Notice>No content parts.</Notice>
      </Show>
      <For each={props.parts}>
        {(part) => (
          <div class="part">
            <div class="part-head">
              <Badge kind={part.kind}>{part.kind}</Badge>
              <span class="mono part-media">{part.mediaType}</span>
              <Show when={part.kind === 'dropped' ? undefined : part.name} keyed>
                {(name) => <span class="part-name">{name}</span>}
              </Show>
              <span class="part-bytes">{formatBytes(part.bytes)}</span>
              <Show when={part.kind !== 'dropped'}>
                <code class="mono part-hash" title={`hash ${part.hash}`}>
                  {part.hash.slice(0, 16)}…
                </code>
                <span
                  class="chips part-tags"
                  title="The part's content tags. None means restricted: the strictest handling applies."
                >
                  <Show
                    when={part.tags.length > 0}
                    fallback={<span class="chip">no tags · restricted</span>}
                  >
                    <For each={part.tags}>{(tag) => <span class="chip">{tag}</span>}</For>
                  </Show>
                </span>
              </Show>
            </div>
            <Switch>
              <Match when={asInline(part)} keyed>
                {(inline) => (
                  <div
                    class="part-text"
                    classList={{ mono: !inline.mediaType.startsWith('text/') }}
                  >
                    {inline.text}
                  </div>
                )}
              </Match>
              <Match when={asRef(part)} keyed>
                {(ref) => (
                  <div class="part-ref">
                    <Show when={isFetchableUrl(ref.uri)} fallback={<StoredFile part={ref} />}>
                      <a class="mono" href={ref.uri} target="_blank" rel="noreferrer">
                        {ref.uri}
                      </a>
                    </Show>
                    <Show when={ref.preview !== undefined}>
                      <blockquote class="part-preview">{ref.preview}</blockquote>
                    </Show>
                  </div>
                )}
              </Match>
              <Match when={asDropped(part)} keyed>
                {(dropped) => <DroppedBody part={dropped} />}
              </Match>
            </Switch>
          </div>
        )}
      </For>
    </div>
  )
}
