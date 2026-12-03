import type { TenantListing } from '@rrharvey/whorl-devtools'
import { createSignal } from 'solid-js'

/**
 * What the screen needs to know about a tenant. The server's listing fits,
 * and so does a plain object, since the id is only ever shown and sent back.
 */
export type TenantSummary = Pick<TenantListing, 'label' | 'lastActivity'> & {
  readonly tenantId: string
}

/**
 * The tenant the user picked in the sidebar. `undefined` until they choose.
 * A module-level signal, not component state, so a deep link that skipped
 * the picker still sees the choice after navigation.
 */
export const [selectedTenant, setSelectedTenant] = createSignal<string | undefined>(undefined)

/**
 * Counts the times the conversation on screen gained events. The conversation
 * screen bumps it and the sidebar reads it, so the sidebar's list picks up a
 * conversation that was just started, and a new message count or last-changed
 * time, without a page reload. A module-level signal because the two are
 * siblings with no parent state to pass it through.
 */
const [conversationChanges, setConversationChanges] = createSignal(0)
export { conversationChanges }

/** Says the conversation on screen gained events. */
export function noteConversationChanged(): void {
  setConversationChanges((count) => count + 1)
}

/**
 * Resolves the effective tenant from the picker choice and the tenant list.
 * A single-tenant database resolves itself. Among several, the one that was
 * active most recently opens first, since that is the one whoever just used
 * the application wants to look at, and the picker is there to switch. Only
 * a database where no tenant has any activity needs a pick. Nothing in the
 * URL says which tenant a conversation id belongs to, so a deep link into
 * another tenant still needs the picker. `undefined` while the list is still
 * loading or unresolved.
 */
export function resolveTenant(tenants: readonly TenantSummary[] | undefined): string | undefined {
  const chosen = selectedTenant()
  if (chosen !== undefined) return chosen
  if (tenants === undefined) return undefined
  if (tenants.length === 1) return tenants[0]?.tenantId
  return mostRecentlyActive(tenants)?.tenantId
}

/** The tenant with the newest activity, or `undefined` when none has any. */
export function mostRecentlyActive(tenants: readonly TenantSummary[]): TenantSummary | undefined {
  let newest: TenantSummary | undefined
  for (const tenant of tenants) {
    if (tenant.lastActivity === undefined) continue
    if (newest?.lastActivity === undefined || tenant.lastActivity > newest.lastActivity) {
      newest = tenant
    }
  }
  return newest
}

/** What the picker shows for a tenant: the host's label, or the id alone. */
export function tenantTitle(tenant: TenantSummary): string {
  return tenant.label === undefined ? tenant.tenantId : `${tenant.label} · ${tenant.tenantId}`
}
