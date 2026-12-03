import { Show } from 'solid-js'
import type { TenantSummary } from '../state.js'
import { WhorlMark } from '../components/WhorlMark.jsx'

export function HomeView(props: {
  readonly tenants: readonly TenantSummary[] | undefined
  readonly needsTenantPick: boolean
  /** The database lists no tenant and nobody has typed one in the sidebar yet. */
  readonly needsTenantName: boolean
}) {
  return (
    <div class="empty-state">
      <WhorlMark class="empty-mark" />
      <h1>Whorl dev tools</h1>
      <Show when={props.tenants !== undefined}>
        <p class="empty-hint">
          {props.needsTenantName
            ? 'This database has no tenants yet. Name one in the sidebar to start the first conversation.'
            : props.tenants?.length === 0
              ? 'Start a conversation in the sidebar.'
              : props.needsTenantPick
                ? 'Pick a tenant in the sidebar to begin.'
                : 'Select a conversation in the sidebar.'}
        </p>
      </Show>
    </div>
  )
}
