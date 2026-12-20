/**
 * Which tenant the dev tools read, and what to call it.
 *
 * Nearly every driver query takes one, so this is the second thing every entry
 * point resolves. The driver's `listTenants` is its own cold-start answer, so
 * this asks it instead of guessing.
 *
 * A tenant id is a stand-in the host issued, and whorl cannot say who it
 * stands for. A host that can hands {@link listTenants} a {@link TenantLabeler},
 * and the name it answers rides beside the id in every listing.
 */

import { tenantId, type TenantId } from '@rrharvey/whorl/events'
import type { StorageDriver } from '@rrharvey/whorl/log'
import { lastActivityOf } from './conversations.js'

/**
 * One tenant in a list, with the host's label and when it was last active.
 *
 * @stable
 */
export interface TenantListing {
  readonly tenantId: TenantId
  /** What the host calls this tenant, when it told us. Never derived here. */
  readonly label?: string
  /**
   * When anything in the tenant last changed: the newest event across its
   * conversations. Lets a screen with several tenants open on the one that
   * was just used. Absent for a tenant with no conversation events.
   */
  readonly lastActivity?: number
}

/**
 * Names a tenant for a person reading the dev tools. The host owns the mapping
 * from a tenant id to whatever it stands for, so only the host can write this.
 * `undefined` leaves the tenant with its id alone.
 *
 * @stable
 */
export type TenantLabeler = (tenantId: TenantId) => string | undefined | Promise<string | undefined>

/**
 * How to label each tenant. The host supplies the labels.
 *
 * @stable
 */
export interface ListTenantsOptions {
  readonly label?: TenantLabeler
}

/**
 * Every tenant the driver holds a stream for, in the driver's order (by id),
 * each with its label from the host and when it was last active. The activity
 * time comes from the tenant's most recently active conversation, which the
 * driver already sorts first.
 *
 * @stable
 */
export async function listTenants(
  driver: StorageDriver,
  options: ListTenantsOptions = {},
): Promise<readonly TenantListing[]> {
  const ids = await driver.listTenants()
  return Promise.all(ids.map((id) => describeTenant(driver, id, options.label)))
}

async function describeTenant(
  driver: StorageDriver,
  id: TenantId,
  label: TenantLabeler | undefined,
): Promise<TenantListing> {
  const [name, [newest]] = await Promise.all([
    label?.(id),
    driver.listConversations({ tenantId: id, limit: 1 }),
  ])
  const lastActivity =
    newest === undefined
      ? undefined
      : await lastActivityOf(driver, { tenantId: id, conversationId: newest })
  return {
    tenantId: id,
    ...(name === undefined ? {} : { label: name }),
    ...(lastActivity === undefined ? {} : { lastActivity }),
  }
}

/**
 * No tenant is findable, or more than one exists and none was named.
 *
 * @advanced
 */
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
 *
 * @advanced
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
