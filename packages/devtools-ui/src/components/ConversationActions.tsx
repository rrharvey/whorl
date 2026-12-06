import { createSignal, Show } from 'solid-js'
import { setConversationArchived, type Scope } from '../api.js'
import { Badge } from './Badge.jsx'
import { DEVTOOLS_PRINCIPAL } from './Composer.jsx'

/**
 * The conversation header's Archive or Unarchive button, and the archived
 * badge. The new state arrives the way every other change does, as an event
 * the screen is already watching, so this keeps no state of its own beyond
 * "a request is out" and the last error.
 */
export function ConversationActions(props: {
  readonly scope: Scope
  readonly archived: boolean
  /** A deleted conversation takes no writes, so it gets no buttons. */
  readonly deleted: boolean
  /** A conversation nothing was written to yet has nothing to archive. */
  readonly empty: boolean
}) {
  const [busy, setBusy] = createSignal(false)
  const [failure, setFailure] = createSignal<string | undefined>(undefined)

  const toggleArchived = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      await setConversationArchived(props.scope, !props.archived, DEVTOOLS_PRINCIPAL)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Show when={props.archived}>
        <span title="Left out of the conversation list until “Show archived” is ticked. A new message unarchives it.">
          <Badge kind="muted">archived</Badge>
        </span>
      </Show>
      <Show when={!props.deleted && !props.empty}>
        <button
          type="button"
          class="ghost-button convo-action"
          disabled={busy()}
          title={
            props.archived
              ? 'Show this conversation in the list again'
              : 'Hide this conversation from the list. Nothing is lost, and Unarchive brings it back.'
          }
          onClick={() => void toggleArchived()}
        >
          {props.archived ? 'Unarchive' : 'Archive'}
        </button>
      </Show>
      <Show when={failure()}>
        {(message) => (
          <span class="convo-action-error" role="alert">
            {message()}
          </span>
        )}
      </Show>
    </>
  )
}
