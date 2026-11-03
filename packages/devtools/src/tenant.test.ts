import { tenantId } from '@rrharvey/whorl-events'
import { SqliteDriver } from '@rrharvey/whorl-sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { listTenants, resolveTenant, TenantResolutionError } from './tenant.js'
import { openConversation } from '@rrharvey/whorl-conversation'
import { conversationId, principalId } from '@rrharvey/whorl-events'
import { inlineText } from '@rrharvey/whorl-run'
import { context, SECRET_HASH_KEY } from './fixtures.test-support.js'

/** Opens a conversation for a tenant, and says something in it when asked. */
async function seedTenant(driver: SqliteDriver, tenant: string, text?: string): Promise<void> {
  const conversation = await openConversation(
    driver,
    { tenantId: tenantId(tenant), conversationId: conversationId('c1') },
    { secretHashKey: SECRET_HASH_KEY, principal: principalId('u1') },
  )
  if (text === undefined) return
  const landed = await conversation.appendMessage({
    ...context(),
    expectedHeadNodeId: conversation.head,
    role: 'user',
    parts: [inlineText(text)],
  })
  if (!landed.ok) throw new Error(`message did not land: ${landed.reason}`)
}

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

describe('listTenants', () => {
  let driver: SqliteDriver

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  it('lists every tenant by id, with when it was last active', async () => {
    const before = Date.now()
    await seedTenant(driver, 'globex', 'hello')
    await seedTenant(driver, 'acme', 'hi')

    const listed = await listTenants(driver)
    expect(listed.map((tenant) => tenant.tenantId)).toEqual([tenantId('acme'), tenantId('globex')])
    for (const tenant of listed) {
      expect(tenant.label).toBeUndefined()
      expect(tenant.lastActivity).toBeGreaterThanOrEqual(before)
    }
  })

  it('a tenant that opened a conversation but never wrote has no activity time', async () => {
    await seedTenant(driver, 'acme')

    const [listed] = await listTenants(driver)
    expect(listed).toEqual({ tenantId: tenantId('acme') })
  })

  it('carries the label the host gives a tenant, and leaves one the host cannot name', async () => {
    await seedTenant(driver, 'acme', 'hi')
    await seedTenant(driver, 'globex', 'hi')

    const listed = await listTenants(driver, {
      label: async (id) => {
        await Promise.resolve()
        return id === tenantId('acme') ? 'Acme Corp' : undefined
      },
    })
    expect(listed.map((tenant) => tenant.label)).toEqual(['Acme Corp', undefined])
  })
})
