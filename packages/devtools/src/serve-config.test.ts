import { createHostRecorder, staticPriceSheet } from '@rharvey/whorl/metrics'
import { describe, expect, it } from 'vitest'
import { checkHostOptions, checkServeConfig, configuredHost } from './serve-config.js'

const HOST = {
  renderer: {},
  adapter: {},
  model: 'fake-model',
  modelSettings: { maxOutputTokens: 256 },
  assembly: { budgetLimit: 1000 },
  secretHashKey: { id: 'k1', key: new Uint8Array(32) },
}

describe('checking what whorl-dev loads', () => {
  it('takes a config with every field it knows', () => {
    const config = {
      db: 'data/agent.db',
      port: 4319,
      hostOptions: { ...HOST, agent: 'weather', callableSkills: { list: [], call: () => [] } },
    }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
  })

  it('takes a host with its own assembly policy', () => {
    const policy = { id: 'test/custom', version: 1, decide: () => ({}), replay: () => [] }
    const config = { db: 'data/agent.db', hostOptions: { ...HOST, policy } }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
  })

  it('takes a config with no host, which only reads', () => {
    expect(checkServeConfig({ db: 'data/agent.db' }, 'devtools.local.mjs')).toEqual({
      db: 'data/agent.db',
    })
  })

  it('names a field it would otherwise drop, at either level', () => {
    expect(() =>
      checkServeConfig(
        { slots: [], hostOptions: { ...HOST, stepSetings: () => ({}) } },
        'devtools.local.mjs',
      ),
    ).toThrow(
      /devtools\.local\.mjs is not a config whorl-dev can run:\n- slots is not a field whorl-dev uses\n- hostOptions\.stepSetings is not a field whorl-dev uses/,
    )
  })

  it('takes a price sheet, and refuses a plain table in its place', () => {
    const table = { 'anthropic/some-model': { inputPerMillion: 1, outputPerMillion: 2 } }
    const config = {
      db: 'data/agent.db',
      prices: staticPriceSheet({ version: 'v1', prices: table }),
    }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
    expect(() => checkServeConfig({ prices: table }, 'devtools.local.mjs')).toThrow(
      /prices must be a price sheet/,
    )
  })

  it('takes a host records provider, and refuses anything that is not a function', () => {
    const config = { db: 'data/agent.db', hostRecords: async () => [] }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
    expect(() => checkServeConfig({ hostRecords: [] }, 'devtools.local.mjs')).toThrow(
      /hostRecords must be a function/,
    )
  })

  it('takes a list of reader names, and refuses anything else', () => {
    const config = { db: 'data/agent.db', readers: ['metrics', 'audit'] }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
    expect(checkServeConfig({ readers: [] }, 'devtools.local.mjs')).toEqual({ readers: [] })
    expect(() => checkServeConfig({ readers: 'metrics' }, 'devtools.local.mjs')).toThrow(
      /readers must be a list of reader names/,
    )
  })

  it('takes a host recorder, and refuses anything that is not one', () => {
    const config = { db: 'data/agent.db', hostRecorder: createHostRecorder() }
    expect(checkServeConfig(config, 'devtools.local.mjs')).toBe(config)
    expect(() => checkServeConfig({ hostRecorder: async () => [] }, 'devtools.local.mjs')).toThrow(
      /hostRecorder must be a recorder/,
    )
  })

  it('names each required host field that is missing', () => {
    const { model: _, modelSettings: __, ...partial } = HOST
    expect(() => checkHostOptions(partial, 'host.mjs')).toThrow(
      /the default export\.model is missing\n- the default export\.modelSettings is missing/,
    )
  })

  it('takes a host with no secret key, which whorl-dev keeps beside the database', () => {
    const { secretHashKey: _, ...keyless } = HOST
    expect(checkHostOptions(keyless, 'host.mjs')).toBe(keyless)
  })

  it('takes several agents by name, with the default and the key they share', () => {
    const { secretHashKey, ...AGENT } = HOST
    const agents = { notes: AGENT, weather: { ...AGENT, agent: 'weather' } }
    const config = { db: 'data/agents.db', agents, defaultAgent: 'weather', secretHashKey }
    expect(checkServeConfig(config, 'whorl.config.ts')).toBe(config)
    expect(configuredHost(checkServeConfig(config, 'whorl.config.ts'))).toEqual({
      agents,
      defaultAgent: 'weather',
      secretHashKey,
    })
    expect(configuredHost({})).toBeUndefined()
  })

  it.each([
    [
      'hostOptions beside agents',
      { hostOptions: HOST, agents: { notes: HOST } },
      /only one of them/,
    ],
    ['a list', { agents: [HOST] }, /agents must be an object/],
    ['an empty map', { agents: {} }, /at least one agent/],
    ['a name the log does not take', { agents: { 'my notes': HOST } }, /"my notes"/],
    ['a missing field', { agents: { notes: {} } }, /agents\.notes\.model is missing/],
    [
      'a field nothing reads',
      { agents: { notes: { ...HOST, stepSetings: 1 } } },
      /agents\.notes\.stepSetings is not a field/,
    ],
    ['a key inside one agent', { agents: { notes: HOST } }, /secretHashKey goes beside agents/],
    ['a default nobody serves', { agents: { notes: HOST }, defaultAgent: 'gone' }, /"gone"/],
    ['a default that is not a name', { agents: { notes: HOST }, defaultAgent: 1 }, /the name of/],
    ['a default with no agents', { defaultAgent: 'notes' }, /defaultAgent goes with agents/],
  ])('refuses %s', (_, config, message) => {
    expect(() => checkServeConfig(config, 'whorl.config.ts')).toThrow(message)
  })

  it('refuses a default export that is not an object', () => {
    expect(() => checkServeConfig('nope', 'devtools.local.mjs')).toThrow(
      'the default export must be an object',
    )
  })
})
