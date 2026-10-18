import { tenantId } from '@rrharvey/whorl-events'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveTenant, TenantResolutionError } from './tenant.js'
import { openConversation } from '@rrharvey/whorl-conversation'
import { conversationId, principalId } from '@rrharvey/whorl-events'

describe('resolveTenant', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('rejects an empty database', async () => {
    await expect(resolveTenant(driver)).rejects.toThrow(TenantResolutionError)
  })

  it('picks the sole tenant', async () => {
    await openConversation(
      driver,
      { tenantId: tenantId('acme'), conversationId: conversationId('c1') },
      {
        secretHashKey: { id: 'k1', key: new Uint8Array(32) },
        principal: principalId('u1'),
      },
    )
    await expect(resolveTenant(driver)).resolves.toBe(tenantId('acme'))
  })

  it('refuses to guess among several', async () => {
    await Promise.all(
      ['acme', 'globex'].map((t) =>
        openConversation(
          driver,
          { tenantId: tenantId(t), conversationId: conversationId('c1') },
          { secretHashKey: { id: 'k1', key: new Uint8Array(32) }, principal: principalId('u1') },
        ),
      ),
    )
    await expect(resolveTenant(driver)).rejects.toThrow(TenantResolutionError)
  })

  it('an explicit tenant always wins, even one the database has never heard of', async () => {
    await expect(resolveTenant(driver, 'ghost')).resolves.toBe(tenantId('ghost'))
  })
})
