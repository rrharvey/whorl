import { fetchTenants } from './api.js'

let currentTenant: string | undefined

export function getTenant(): string | undefined {
  return currentTenant
}

export function setTenant(tenant: string | undefined): void {
  currentTenant = tenant
}

export class AmbiguousTenantError extends Error {}

/**
 * Resolves a tenant for a deep link that skipped the home page's picker
 * (e.g. a page refresh on a run URL). A single-tenant database resolves
 * itself silently; more than one needs the picker on the home page, since
 * nothing in the URL says which tenant a bare conversation id belongs to.
 */
export async function ensureTenant(): Promise<string | undefined> {
  if (currentTenant !== undefined) return currentTenant
  const { tenants } = await fetchTenants()
  if (tenants.length === 1) {
    currentTenant = tenants[0]
    return currentTenant
  }
  if (tenants.length > 1) {
    throw new AmbiguousTenantError('multiple tenants — pick one on the home page first')
  }
  return undefined
}
