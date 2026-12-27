import { createResource, createSignal, Show } from 'solid-js'
import {
  deleteConversation,
  fetchCapabilities,
  setConversationArchived,
  type Capabilities,
  type Scope,
} from '../api.js'
import { routeHref } from '../router.js'
import { noteConversationChanged } from '../state.js'
import { Badge } from './Badge.jsx'
import { DEVTOOLS_PRINCIPAL } from './Composer.jsx'

/**
 * The conversation header's Archive, Unarchive and Delete buttons, and the
 * archived badge. A new state arrives the way every other change does, as an
 * event the screen is already watching, so this keeps no state of its own
 * beyond a request in flight, the open confirm and the last answer.
 */
export function ConversationActions(props: {
  readonly scope: Scope
  /** What the confirm calls the conversation: its first line, or its id. */
  readonly title: string
  readonly archived: boolean
  /** Marked deleted. It takes no writes, so only Delete is left, to finish erasing it. */
  readonly deleted: boolean
  /** A conversation nothing was written to yet has nothing to archive or delete. */
  readonly empty: boolean
}) {
  const [busy, setBusy] = createSignal(false)
  const [failure, setFailure] = createSignal<string | undefined>(undefined)
  const [confirming, setConfirming] = createSignal(false)
  const [waitingOn, setWaitingOn] = createSignal<readonly string[] | undefined>(undefined)
  // Asked once per screen. A failed answer leaves Delete hidden, the safe way.
  const [capabilities] = createResource(
    async (): Promise<Capabilities> =>
      fetchCapabilities().catch(() => ({ write: false, delete: false })),
  )
  const canDelete = () => capabilities()?.delete === true && !props.empty

  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      await work()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const toggleArchived = () =>
    act(async () => {
      await setConversationArchived(props.scope, !props.archived, DEVTOOLS_PRINCIPAL)
    })

  const deleteForGood = () =>
    act(async () => {
      const outcome = await deleteConversation(props.scope, DEVTOOLS_PRINCIPAL)
      setConfirming(false)
      noteConversationChanged()
      if (outcome.destroyed) {
        location.hash = routeHref({ view: 'home' })
        return
      }
      setWaitingOn(outcome.waitingOn)
    })

  return (
    <>
      <Show when={props.archived && !props.deleted}>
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
      <Show when={canDelete()}>
        <button
          type="button"
          class="ghost-button convo-action convo-delete"
          disabled={busy() || confirming()}
          title={
            props.deleted
              ? 'Erase what is left of this deleted conversation, once the readers have caught up'
              : 'Erase this conversation for good'
          }
          onClick={() => (props.deleted ? void deleteForGood() : setConfirming(true))}
        >
          {props.deleted ? 'Finish erasing' : 'Delete'}
        </button>
      </Show>
      <Show when={failure()}>
        {(message) => (
          <span class="convo-action-error" role="alert">
            {message()}
          </span>
        )}
      </Show>
      <Show when={waitingOn()}>
        {(readers) => (
          <span class="convo-action-note" role="status">
            Deleted. Erasing once {readers().length === 0 ? 'the readers' : readers().join(', ')}{' '}
            {readers().length === 1 ? 'catches' : 'catch'} up. Finish erasing tries again.
          </span>
        )}
      </Show>
      <Show when={confirming()}>
        <div class="convo-confirm" role="alertdialog" aria-label="Delete this conversation">
          <p>
            Delete “{props.title}”? This erases the conversation, its runs and the outside calls
            your code recorded for it. It cannot be undone. Archive hides it and keeps it instead.
          </p>
          <div class="convo-confirm-buttons">
            <button
              type="button"
              class="convo-delete-confirm"
              disabled={busy()}
              onClick={() => void deleteForGood()}
            >
              Delete for good
            </button>
            <button type="button" class="ghost-button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      </Show>
    </>
  )
}
