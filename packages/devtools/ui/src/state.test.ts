import { afterEach, describe, expect, it } from 'vitest'
import { mostRecentlyActive, resolveTenant, setSelectedTenant, tenantTitle } from './state.js'

const acme = { tenantId: 'acme', label: 'Acme Corp', lastActivity: 1_000 }
const globex = { tenantId: 'globex', lastActivity: 2_000 }
const quiet = { tenantId: 'quiet' }

describe('resolveTenant', () => {
  afterEach(() => setSelectedTenant(undefined))

  it('is nothing while the list is loading', () => {
    expect(resolveTenant(undefined)).toBeUndefined()
  })

  it('resolves a lone tenant by itself', () => {
    expect(resolveTenant([quiet])).toBe('quiet')
  })

  it('opens on the most recently active of several', () => {
    expect(resolveTenant([acme, globex, quiet])).toBe('globex')
  })

  it('needs a pick when no tenant has any activity', () => {
    expect(resolveTenant([quiet, { tenantId: 'other' }])).toBeUndefined()
  })

  it('the picker wins over activity', () => {
    setSelectedTenant('acme')
    expect(resolveTenant([acme, globex])).toBe('acme')
  })
})

describe('mostRecentlyActive', () => {
  it('skips tenants with no activity', () => {
    expect(mostRecentlyActive([quiet, acme])).toBe(acme)
    expect(mostRecentlyActive([quiet])).toBeUndefined()
  })
})

describe('tenantTitle', () => {
  it('shows the label beside the id, or the id alone', () => {
    expect(tenantTitle(acme)).toBe('Acme Corp · acme')
    expect(tenantTitle(globex)).toBe('globex')
  })
})
