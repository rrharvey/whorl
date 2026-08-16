import { createSignal } from 'solid-js'

/**
 * The tenant the user picked in the sidebar. `undefined` until they choose.
 * A module-level signal, not component state, so a deep link that skipped
 * the picker still sees the choice after navigation.
 */
export const [selectedTenant, setSelectedTenant] = createSignal<string | undefined>(undefined)

/**
 * Resolves the effective tenant from the picker choice and the tenant list.
 * A single-tenant database resolves itself silently; more than one needs a
 * pick, since nothing in the URL says which tenant a conversation id
 * belongs to. `undefined` while the list is still loading or unpicked.
 */
export function resolveTenant(tenants: readonly string[] | undefined): string | undefined {
  const chosen = selectedTenant()
  if (chosen !== undefined) return chosen
  if (tenants !== undefined && tenants.length === 1) return tenants[0]
  return undefined
}
