import { describe, expect, it } from 'vitest'
import { checkHostOptions, checkServeConfig } from './serve-config.js'

const HOST = {
  renderer: {},
  adapter: {},
  model: 'fake-model',
  sampling: { maxOutputTokens: 256 },
  assembly: { budgetLimit: 1000 },
  secretHashKey: { id: 'k1', key: new Uint8Array(32) },
}

describe('checking what whorl-dev loads', () => {
  it('takes a config with every field it knows', () => {
    const config = { db: 'data/agent.db', port: 4319, hostOptions: { ...HOST, agent: 'weather' } }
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

  it('names each required host field that is missing', () => {
    const { model: _, secretHashKey: __, ...partial } = HOST
    expect(() => checkHostOptions(partial, 'host.mjs')).toThrow(
      /the default export\.model is missing\n- the default export\.secretHashKey is missing/,
    )
  })

  it('refuses a default export that is not an object', () => {
    expect(() => checkServeConfig('nope', 'devtools.local.mjs')).toThrow(
      'the default export must be an object',
    )
  })
})
