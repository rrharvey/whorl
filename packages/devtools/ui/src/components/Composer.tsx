/**
 * Where you say something to the conversation.
 *
 * The message names the head it follows, so if the conversation moved while
 * you were typing — a run finished, another window said something — the server
 * refuses it rather than putting your words in the wrong place. The refusal is
 * shown as something to try again, not as a failure: by the time you read it,
 * the stream has already caught up and the same words will land.
 *
 * Files are attached with the clip button. Each one is uploaded as soon as it
 * is picked, so a file the server refuses says so before the message is sent,
 * and the message then names the stored files. A message may be files alone.
 *
 * Typing a slash lists the skills a person may call on this agent. A message
 * that starts with `/name` calls that skill, and the rest of it goes as the
 * skill's arguments. Any other message that starts with a slash is sent as it
 * is.
 *
 * Data reaches the DOM as text nodes only, never through Solid's `innerHTML`
 * prop — the same rule the rest of this package holds.
 */

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import { parseSkillCall } from '@rharvey/whorl/browser'
import type { MessageFile, Scope, SkillChoice, UploadedFile } from '../api.js'
import { DevtoolsApiError, isNotConfigured, sendMessage, uploadFile } from '../api.js'
import { formatBytes } from '../format.js'
import type { ConversationAgent } from '../state.js'

/**
 * Who the dev tools are, when they write. Not a person: this server is a
 * single local operator's, and the log wants a stable pseudonym rather than
 * anyone's real name.
 */
export const DEVTOOLS_PRINCIPAL = 'devtools'

/** Only the fields a message names a file by, without the size and hash the upload answered. */
function namingFields(file: UploadedFile): MessageFile {
  return file.name === undefined
    ? { uri: file.uri, mediaType: file.mediaType }
    : { uri: file.uri, mediaType: file.mediaType, name: file.name }
}

function saying(error: unknown): string {
  if (isNotConfigured(error)) {
    return 'This server was started without a model, so it can only read. Give `whorl-dev` a host to say anything.'
  }
  if (error instanceof DevtoolsApiError && error.status === 409) {
    // A conversation that belongs to another agent comes back with its own explanation.
    if (error.message !== 'unknown error' && error.message !== 'stale-head') return error.message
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
  /** Which agent answers here. Left out, the screen says nothing about agents. */
  readonly agent?: ConversationAgent
}) {
  const [text, setText] = createSignal('')
  const [sending, setSending] = createSignal(false)
  const [trouble, setTrouble] = createSignal<string | undefined>()
  const [files, setFiles] = createSignal<readonly UploadedFile[]>([])
  const [uploading, setUploading] = createSignal(0)
  const [marked, setMarked] = createSignal(0)
  const [dismissed, setDismissed] = createSignal<string | undefined>()

  const choices = (): readonly SkillChoice[] => props.agent?.skills ?? []
  // The list is open while the name is still being typed: a slash, then no
  // space yet. Escape shuts it until the text changes.
  const offered = createMemo((): readonly SkillChoice[] => {
    const typed = text()
    if (!/^\/\S*$/.test(typed) || typed === dismissed()) return []
    return choices().filter((skill) => skill.name.startsWith(typed.slice(1)))
  })
  createEffect(on(offered, () => setMarked(0)))
  const pick = (skill: SkillChoice): void => {
    setText(`/${skill.name} `)
    box?.focus()
  }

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

  const closed = (): boolean => props.deleted || props.agent?.missing === true

  const placeholder = (): string => {
    if (props.deleted) return 'This conversation is deleted.'
    const agent = props.agent?.shown
    if (props.agent?.missing === true) {
      return `This conversation belongs to the agent ${agent}, which is not in the config. You can read it, but nobody can answer.`
    }
    if (props.replyTo !== undefined) return 'Reply from here…'
    const say = agent === undefined ? 'Say something…' : `Say something to ${agent}…`
    return choices().length === 0 ? say : `${say} Type / for skills.`
  }

  const ready = (): boolean =>
    !sending() && !closed() && uploading() === 0 && (text().trim().length > 0 || files().length > 0)

  // Uploads them all at once, then adds the stored ones in the order picked,
  // so the message lists them that way.
  const attach = async (picked: readonly File[]): Promise<void> => {
    setTrouble(undefined)
    setUploading((count) => count + picked.length)
    const outcomes = await Promise.allSettled(picked.map((file) => uploadFile(props.scope, file)))
    setUploading((count) => count - picked.length)
    const stored: UploadedFile[] = []
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') stored.push(outcome.value)
      else setTrouble(saying(outcome.reason))
    }
    setFiles((current) => [...current, ...stored])
  }

  const send = async (): Promise<void> => {
    if (!ready()) return
    const call = parseSkillCall(text().trim(), choices())
    const words = call?.text ?? text().trim()
    const attached = files()
    const replyTo = props.replyTo
    setSending(true)
    setTrouble(undefined)
    try {
      await sendMessage(props.scope, {
        principal: DEVTOOLS_PRINCIPAL,
        text: words,
        expectedHeadNodeId: props.head ?? null,
        ...(props.agent?.first === undefined ? {} : { agent: props.agent.first }),
        ...(attached.length === 0
          ? {}
          : {
              files: attached.map(namingFields),
            }),
        ...(call === undefined ? {} : { skill: call.skill }),
        ...(replyTo === undefined ? {} : { fork: { fromNodeId: replyTo.nodeId, reason: 'fork' } }),
      })
      // Cleared only once it has landed, so a refused message is still there
      // to send again.
      setText('')
      setFiles([])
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
      <Show when={files().length > 0 || uploading() > 0}>
        <p class="composer-files chips">
          <For each={files()}>
            {(file) => (
              <span class="chip composer-file">
                {file.name ?? file.mediaType} · {formatBytes(file.bytes)}
                <button
                  type="button"
                  class="ghost-button"
                  aria-label={`remove ${file.name ?? file.mediaType}`}
                  onClick={() => setFiles((current) => current.filter((each) => each !== file))}
                >
                  ×
                </button>
              </span>
            )}
          </For>
          <Show when={uploading() > 0}>
            <span class="chip">uploading…</span>
          </Show>
        </p>
      </Show>
      <Show when={offered().length > 0}>
        <ul class="composer-skills" role="listbox" aria-label="Skills you can call">
          <For each={offered()}>
            {(skill, index) => (
              <li
                role="option"
                aria-selected={index() === marked()}
                // Before the box loses focus, so the pick lands with the caret still in it.
                onMouseDown={(press) => {
                  press.preventDefault()
                  pick(skill)
                }}
              >
                <span class="mono">
                  /{skill.name}
                  <Show when={skill.argumentHint}>
                    <span class="dim"> {skill.argumentHint}</span>
                  </Show>
                </span>
                <span class="dim">{skill.description}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <label class="composer-attach ghost-button" title="Attach images or files">
        <input
          type="file"
          multiple
          disabled={closed() || sending()}
          onChange={(change) => {
            const picked = [...(change.currentTarget.files ?? [])]
            // Cleared so picking the same file again still fires a change.
            change.currentTarget.value = ''
            void attach(picked)
          }}
        />
        attach
      </label>
      <textarea
        ref={(el) => (box = el)}
        class="composer-text"
        rows="2"
        placeholder={placeholder()}
        disabled={closed()}
        value={text()}
        onInput={(input) => setText(input.currentTarget.value)}
        onKeyDown={(keyboard) => {
          // Enter sends, because this is a chat box. A newline is still there
          // on Shift. The arrow keys walking the stream are stopped from here
          // by the workspace's own check for a field having focus.
          const list = offered()
          const skill = list[marked()]
          if (skill !== undefined) {
            // While the list is open the keys work it: the arrows move the
            // mark, Enter or Tab takes the marked skill, and Escape shuts it.
            const step = keyboard.key === 'ArrowDown' ? 1 : keyboard.key === 'ArrowUp' ? -1 : 0
            if (step !== 0) {
              keyboard.preventDefault()
              setMarked((marked() + step + list.length) % list.length)
              return
            }
            if (keyboard.key === 'Escape') {
              keyboard.preventDefault()
              setDismissed(text())
              return
            }
            // A name typed in full and sent is the call itself, with no arguments.
            const typedInFull = text() === `/${skill.name}` && keyboard.key === 'Enter'
            if (
              (keyboard.key === 'Enter' && !keyboard.shiftKey && !typedInFull) ||
              keyboard.key === 'Tab'
            ) {
              keyboard.preventDefault()
              pick(skill)
              return
            }
          }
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
