/**
 * Which tenant the dev tools read.
 *
 * Nearly every driver query takes one, so this is the second thing every entry
 * point resolves. `listTenants` is the driver's own cold-start answer, so this
 * asks it rather than guessing.
 */

import { tenantId, type TenantId } from '@rrharvey/whorl-events'
import type { StorageDriver } from '@rrharvey/whorl-log'

/** No tenant is findable, or more than one exists and none was named. */
export class TenantResolutionError extends Error {
  override readonly name = 'TenantResolutionError'
  readonly code: 'no-tenants' | 'ambiguous-tenant'

  constructor(code: 'no-tenants' | 'ambiguous-tenant', message: string) {
    super(message)
    this.code = code
  }
}

/**
 * An explicit tenant wins. Otherwise: the sole tenant in the database, or an
 * error naming every candidate — never a silent guess among several.
 */
export async function resolveTenant(driver: StorageDriver, explicit?: string): Promise<TenantId> {
  if (explicit !== undefined) return tenantId(explicit)

  const tenants = await driver.listTenants()
  if (tenants.length === 0) {
    throw new TenantResolutionError('no-tenants', 'this database holds no streams for any tenant')
  }
  if (tenants.length > 1) {
    throw new TenantResolutionError(
      'ambiguous-tenant',
      `more than one tenant is in this database — pass one: ${tenants.join(', ')}`,
    )
  }
  const [only] = tenants
  if (only === undefined) {
    throw new TenantResolutionError('no-tenants', 'this database holds no streams for any tenant')
  }
  return only
}
