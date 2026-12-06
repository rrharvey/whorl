/**
 * Where you say something to the conversation.
 *
 * The message names the head it follows, so if the conversation moved while
 * you were typing — a run finished, another window said something — the server
 * refuses it rather than putting your words in the wrong place. The refusal is
 * shown as something to try again, not as a failure: by the time you read it,
 * the stream has already caught up and the same words will land.
 *
 * Data reaches the DOM as text nodes only, never through Solid's `innerHTML`
 * prop — the same rule the rest of this package holds.
 */

import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js'
import type { Scope } from '../api.js'
import { DevtoolsApiError, isNotConfigured, sendMessage } from '../api.js'

/**
 * Who the dev tools are, when they write. Not a person: this server is a
 * single local operator's, and the log wants a stable pseudonym rather than
 * anyone's real name.
 */
export const DEVTOOLS_PRINCIPAL = 'devtools'

function saying(error: unknown): string {
  if (isNotConfigured(error)) {
    return 'This server was started without a model, so it can only read. Give `whorl-dev` a host to say anything.'
  }
  if (error instanceof DevtoolsApiError && error.status === 409) {
    return 'The conversation moved on while you were typing. It is up to date now — send again.'
  }
  if (error instanceof DevtoolsApiError && error.status === 410) {
    // An erased conversation's id comes back with its own explanation.
    return error.message === 'unknown error' ? 'This conversation has been deleted.' : error.message
  }
  return error instanceof Error ? error.message : String(error)
}

export function Composer(props: {
  readonly scope: Scope
  /** The message a new one would follow. Absent means the conversation is empty. */
  readonly head: string | undefined
  readonly deleted: boolean
  /**
   * Set while replying to an earlier node instead of the head — cuts a
   * branch there rather than appending under the live head.
   */
  readonly replyTo: { readonly nodeId: string; readonly preview: string } | undefined
  readonly onClearReply: () => void
}) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [trouble, setTrouble] = createSignal<string | undefined>()

  // The box grows with what is typed, up to the max-height in the stylesheet,
  // and only then scrolls. A textarea's own height never matches its text
  // exactly, so a fixed one shows a scrollbar for a sliver of overflow.
  let box: HTMLTextAreaElement | undefined
  const fit = (): void => {
    if (box === undefined) return
    // Back to the height of its rows first, so the box can shrink as well.
    box.style.height = 'auto'
    const border = box.offsetHeight - box.clientHeight
    box.style.height = `${box.scrollHeight + border}px`
    box.style.overflowY = box.scrollHeight > box.clientHeight ? 'auto' : 'hidden'
  }
  // Runs on every change of the text, including the clear after a send,
  // which fires no input event.
  createEffect(on(text, fit))
  // A narrower window wraps the text onto more lines, so the box fits itself
  // again whenever its width changes.
  onMount(() => {
    if (box === undefined || typeof ResizeObserver === 'undefined') return
    let width = box.clientWidth
    const watcher = new ResizeObserver(() => {
      if (box === undefined || box.clientWidth === width) return
      width = box.clientWidth
      fit()
    })
    watcher.observe(box)
    onCleanup(() => watcher.disconnect())
  })

  const ready = (): boolean => !sending() && !props.deleted && text().trim().length > 0

  const send = async (): Promise<void> => {
    if (!ready()) return
    const words = text().trim()
    const replyTo = props.replyTo
    setSending(true)
    setTrouble(undefined)
    try {
      await sendMessage(props.scope, {
        principal: DEVTOOLS_PRINCIPAL,
        text: words,
        expectedHeadNodeId: props.head ?? null,
        ...(replyTo === undefined ? {} : { fork: { fromNodeId: replyTo.nodeId, reason: 'fork' } }),
      })
      // Cleared only once it has landed, so a refused message is still there
      // to send again.
      setText('')
      if (replyTo !== undefined) props.onClearReply()
    } catch (error) {
      setTrouble(saying(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <form
      class="composer"
      onSubmit={(submit) => {
        submit.preventDefault()
        void send()
      }}
    >
      <Show when={props.replyTo} keyed>
        {(replyTo) => (
          <p class="composer-reply-banner">
            replying to <span class="mono">{replyTo.preview}</span>
            <button type="button" class="ghost-button" onClick={props.onClearReply}>
              cancel
            </button>
          </p>
        )}
      </Show>
      <textarea
        ref={(el) => (box = el)}
        class="composer-text"
        rows="2"
        placeholder={
          props.deleted
            ? 'This conversation is deleted.'
            : props.replyTo === undefined
              ? 'Say something…'
              : 'Reply from here…'
        }
        disabled={props.deleted}
        value={text()}
        onInput={(input) => setText(input.currentTarget.value)}
        onKeyDown={(keyboard) => {
          // Enter sends, because this is a chat box. A newline is still there
          // on Shift. The arrow keys walking the stream are stopped from here
          // by the workspace's own check for a field having focus.
          if (keyboard.key !== 'Enter' || keyboard.shiftKey) return
          keyboard.preventDefault()
          void send()
        }}
      />
      <button type="submit" disabled={!ready()}>
        {sending() ? 'Sending…' : props.replyTo === undefined ? 'Send' : 'Branch'}
      </button>
      <Show when={trouble()} keyed>
        {(words) => <p class="composer-trouble">{words}</p>}
      </Show>
    </form>
  )
}
