import { describe, expect, it } from 'vitest'
import { allowsTier, defaultEvalSpec, type OfflineEvalSpec } from './eval.js'

const read: OfflineEvalSpec = {
  identityFields: ['path'],
  incidentalFields: [],
  allowPositionalMatch: false,
  safeToReplayLive: false,
  defaultMissPolicy: 'fail',
}

describe('allowsTier', () => {
  it('refuses positional unless the tool opted in', () => {
    expect(allowsTier(read, 'positional')).toBe(false)
  })

  it('allows positional once the tool opts in', () => {
    expect(allowsTier({ ...read, allowPositionalMatch: true }, 'positional')).toBe(true)
  })

  it('allows the stronger tiers regardless', () => {
    expect(allowsTier(read, 'exact')).toBe(true)
    expect(allowsTier(read, 'identity')).toBe(true)
  })

  it('refuses a tier it has never heard of', () => {
    expect(allowsTier(read, 'vibes')).toBe(false)
  })
})

describe('defaultEvalSpec', () => {
  it('is the strictest reading of every field', () => {
    // What opting out costs, in one place a host can read. A miss is louder
    // than the wrong fixture answering.
    expect(defaultEvalSpec(false)).toStrictEqual({
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      safeToReplayLive: false,
      defaultMissPolicy: 'fail',
    })
  })

  it('leaves safeToReplayLive off an effectful tool, where it means nothing', () => {
    expect(defaultEvalSpec(true)).toStrictEqual({
      identityFields: [],
      incidentalFields: [],
      allowPositionalMatch: false,
      defaultMissPolicy: 'fail',
    })
  })

  it('never matches positionally', () => {
    expect(allowsTier(defaultEvalSpec(false), 'positional')).toBe(false)
  })
})
