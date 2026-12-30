import { afterEach, describe, expect, it } from 'vitest'
import {
  agentChoices,
  conversationAgent,
  mostRecentlyActive,
  pickAgent,
  pickedAgent,
  resolveTenant,
  setSelectedTenant,
  setServer,
  tenantTitle,
} from './state.js'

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

const EMPTY = { nodes: [] }
const said = (agent?: string) => ({ nodes: [{}], ...(agent === undefined ? {} : { agent }) })
const serving = (...names: string[]) =>
  setServer({
    write: true,
    delete: true,
    agents: names.map((name) => ({ name, model: 'm' })),
    ...(names[0] === undefined ? {} : { defaultAgent: names[0] }),
  })

describe('the agents a server runs', () => {
  afterEach(() => {
    setServer(undefined)
    globalThis.localStorage.clear()
  })

  it('offers no choice and shows no name with one agent', () => {
    serving('notes')
    expect(agentChoices()).toEqual([])
    expect(conversationAgent(EMPTY)).toEqual({ missing: false })
    expect(conversationAgent(said('notes'))).toEqual({ missing: false })
  })

  it('sends a new conversation to the default until one is picked, and remembers the pick', () => {
    serving('notes', 'weather')
    expect(pickedAgent()).toBe('notes')
    pickAgent('weather')
    expect(conversationAgent(EMPTY)).toEqual({ missing: false, shown: 'weather', first: 'weather' })
    expect(globalThis.localStorage.getItem('whorl.devtools.agent')).toBe('weather')
    // The picked agent left the config.
    serving('notes', 'tasks')
    expect(pickedAgent()).toBe('notes')
  })

  it("shows a conversation's own agent, whichever is picked", () => {
    serving('notes', 'weather')
    pickAgent('weather')
    expect(conversationAgent(said('notes'))).toEqual({ missing: false, shown: 'notes' })
  })

  it('marks a conversation whose agent is not in the config, with one agent too', () => {
    serving('notes')
    expect(conversationAgent(said('gone'))).toEqual({ missing: true, shown: 'gone' })
    setServer({ write: true, delete: true, agents: [{ model: 'm' }] })
    expect(conversationAgent(said('gone'))).toEqual({ missing: true, shown: 'gone' })
  })

  it('offers the skills of the agent a conversation has, or is about to get', () => {
    const skills = [{ name: 'refund-help', description: 'Explains a refund.' }]
    setServer({ write: true, delete: true, agents: [{ model: 'm', skills }] })
    expect(conversationAgent(EMPTY).skills).toBe(skills)
    expect(conversationAgent(said()).skills).toBe(skills)
    setServer({
      write: true,
      delete: true,
      defaultAgent: 'notes',
      agents: [
        { name: 'notes', model: 'm' },
        { name: 'shop', model: 'm', skills },
      ],
    })
    expect(conversationAgent(EMPTY)).not.toHaveProperty('skills')
    expect(conversationAgent(said('shop')).skills).toBe(skills)
    expect(conversationAgent(said('gone'))).not.toHaveProperty('skills')
    pickAgent('shop')
    expect(conversationAgent(EMPTY).skills).toBe(skills)
  })

  it('says nothing is missing on a server that only reads', () => {
    setServer({ write: false, delete: false, agents: [] })
    expect(conversationAgent(said('notes'))).toEqual({ missing: false })
  })
})
