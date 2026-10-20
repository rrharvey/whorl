import { IconCheck, IconCopy } from '@tabler/icons-solidjs'
import { createSignal, onCleanup } from 'solid-js'

/** How long the check mark stays up after a copy. */
const COPIED_MS = 1200

/**
 * An icon button that copies `text` to the clipboard. The icon turns into a
 * check mark for a moment, and the label says "Copied", so a person using a
 * screen reader hears the result too. A browser that refuses the copy leaves
 * the icon as it was.
 */
export function CopyButton(props: { readonly text: string; readonly label: string }) {
  const [copied, setCopied] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))

  const copy = () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(props.text)
      } catch {
        return
      }
      setCopied(true)
      clearTimeout(timer)
      timer = setTimeout(() => setCopied(false), COPIED_MS)
    })()
  }

  return (
    <button
      type="button"
      class="icon-button"
      classList={{ copied: copied() }}
      title={copied() ? 'Copied' : props.label}
      aria-label={copied() ? 'Copied' : props.label}
      onClick={copy}
    >
      {copied() ? (
        <IconCheck size={15} strokeWidth={2} />
      ) : (
        <IconCopy size={15} strokeWidth={1.8} />
      )}
    </button>
  )
}
