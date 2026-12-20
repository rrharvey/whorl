import { describe, expect, it } from 'vitest'
import {
  allowsTier,
  defaultEvalSpec,
  type EffectfulEvalSpec,
  type OfflineEvalSpec,
  type ToolEvalSpec,
} from './eval.js'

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

  it('declares no stub result, since it never stubs', () => {
    expect(defaultEvalSpec(false)).not.toHaveProperty('stubResult')
  })
})

describe('the stub coupling', () => {
  it('takes a stub that declares its result', () => {
    const search: OfflineEvalSpec = {
      ...read,
      defaultMissPolicy: 'stub',
      stubResult: { content: 'no results', isError: false },
    }
    expect(search.stubResult?.content).toBe('no results')
  })

  it('refuses a stub with no result, at compile time', () => {
    // The whole literal is what fails, not one property, because the policy and
    // the result are two halves of one choice.
    // @ts-expect-error a stub with no result has nothing to answer with
    const search: OfflineEvalSpec = { ...read, defaultMissPolicy: 'stub' }
    expect(search.defaultMissPolicy).toBe('stub')
  })

  it('refuses a result under a policy that would never read it', () => {
    // @ts-expect-error nothing reads a stub result on a failing miss
    const search: OfflineEvalSpec = { ...read, stubResult: { content: 'no results' } }
    expect(search.defaultMissPolicy).toBe('fail')
  })

  it('refuses a result on an effectful tool, which may not stub at all', () => {
    const send: EffectfulEvalSpec = {
      identityFields: ['to'],
      incidentalFields: [],
      allowPositionalMatch: false,
      defaultMissPolicy: 'fail',
      // @ts-expect-error pretending a payment succeeded is worse than failing
      stubResult: { content: 'sent' },
    }
    expect(send.defaultMissPolicy).toBe('fail')
  })

  it('holds under the type a host actually writes down', () => {
    // The rule has to survive the wide union too. A host that annotates with
    // `ToolEvalSpec` rather than one variant must not slip past it.
    // @ts-expect-error a stub with no result has nothing to answer with
    const search: ToolEvalSpec = { ...read, defaultMissPolicy: 'stub' }
    expect(search.defaultMissPolicy).toBe('stub')
  })
})
