import { describe, expect, it } from 'vitest'
import { AssemblyError } from './policy.js'
import { addProviderOptions } from './provider-options.js'
import type { ModelSettings } from './render.js'

const RESERVED = {
  top_p: 'use topP',
  messages: 'the conversation supplies them',
  'out.effort': 'use effort',
}

function merged(
  body: Record<string, unknown>,
  options: Record<string, unknown>,
  without: readonly string[] = [],
): Record<string, unknown> {
  const settings: ModelSettings = { maxOutputTokens: 1, providerOptions: { acme: options } }
  addProviderOptions(body, 'acme', settings, RESERVED, without)
  return body
}

describe('addProviderOptions', () => {
  it('leaves the body alone with no options, and with options for another provider only', () => {
    const body = { model: 'm' }
    addProviderOptions(body, 'acme', { maxOutputTokens: 1 }, RESERVED)
    addProviderOptions(
      body,
      'acme',
      { maxOutputTokens: 1, providerOptions: { other: { tier: 'fast' } } },
      RESERVED,
    )
    expect(body).toStrictEqual({ model: 'm' })
  })

  it('adds a field after the ones the renderer wrote', () => {
    expect(JSON.stringify(merged({ model: 'm' }, { tier: 'fast' }))).toBe(
      '{"model":"m","tier":"fast"}',
    )
  })

  it('merges into an object the renderer wrote, and replaces a value or a list whole', () => {
    expect(
      merged(
        { out: { effort: 'low' }, think: { type: 'auto' }, list: [1, 2] },
        { out: { budget: 5 }, think: { type: 'fixed', tokens: 9 }, list: [3] },
      ),
    ).toStrictEqual({
      out: { effort: 'low', budget: 5 },
      think: { type: 'fixed', tokens: 9 },
      list: [3],
    })
  })

  it('does not change an object the body shares with its caller', () => {
    const shared = { type: 'auto' }
    merged({ think: shared }, { think: { tokens: 9 } })
    expect(shared).toStrictEqual({ type: 'auto' })
  })

  it.each([
    [{ top_p: 0.5 }, 'providerOptions.acme sets top_p, which Whorl controls: use topP'],
    [{ messages: [] }, 'sets messages'],
    [{ out: { effort: 'high' } }, 'providerOptions.acme sets out.effort'],
    // Either of these would drop the effort Whorl wrote inside `out`.
    [{ out: null }, 'sets out.effort'],
    [{ out: 'x' }, 'sets out.effort'],
  ])('refuses %j, even when the request does not hold the field', (options, message) => {
    expect(() => merged({}, options)).toThrow(message)
    expect(() => merged({}, options)).toThrow(AssemblyError)
  })

  it('writes what a rebuild from the log would, for values JSON changes', () => {
    const options = { gone: undefined, at: new Date(0), think: { type: undefined } }
    const live = merged({ think: { type: 'auto' } }, options)
    // The log holds the options as JSON, so this is what a rebuild is given.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const recorded = JSON.parse(JSON.stringify(options)) as Record<string, unknown>
    expect(JSON.stringify(live)).toBe(JSON.stringify(merged({ think: { type: 'auto' } }, recorded)))
    expect(live).toStrictEqual({ think: { type: 'auto' }, at: '1970-01-01T00:00:00.000Z' })
  })

  it('leaves out the options it is told to', () => {
    expect(merged({}, { think: { tokens: 9 }, tier: 'fast' }, ['think'])).toStrictEqual({
      tier: 'fast',
    })
  })
})
