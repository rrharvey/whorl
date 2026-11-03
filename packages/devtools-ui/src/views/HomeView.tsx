import { Show } from 'solid-js'
import type { TenantSummary } from '../state.js'
import { WhorlMark } from '../components/WhorlMark.jsx'

export function HomeView(props: {
  readonly tenants: readonly TenantSummary[] | undefined
  readonly needsTenantPick: boolean
}) {
  return (
    <div class="empty-state">
      <WhorlMark class="empty-mark" />
      <h1>Whorl dev tools</h1>
      <Show when={props.tenants !== undefined}>
        <p class="empty-hint">
          {props.tenants?.length === 0
            ? 'No tenants in this database.'
            : props.needsTenantPick
              ? 'Pick a tenant in the sidebar to begin.'
              : 'Select a conversation in the sidebar.'}
        </p>
      </Show>
    </div>
  )
}
