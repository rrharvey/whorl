import type { NormalizedUsage } from '../run/index.js'
import { describe, expect, it } from 'vitest'
import {
  priceSpend,
  priceUsage,
  staticPriceSheet,
  type PriceSheet,
  type PriceSheetSpec,
} from './price.js'

const SHEET = staticPriceSheet({
  version: '2026-08-01',
  prices: {
    'anthropic/claude-sonnet-5': {
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
    },
  },
})

const MODEL = { providerId: 'anthropic', model: 'claude-sonnet-5' }
const USAGE: NormalizedUsage = { inputTokens: 1_000_000, outputTokens: 100_000 }

const versionAt = (input: number, extra: Partial<PriceSheetSpec> = {}): string =>
  staticPriceSheet({
    prices: { 'acme/big': { inputPerMillion: input, outputPerMillion: 2 } },
    ...extra,
  }).version

describe('staticPriceSheet with no version', () => {
  it('changes when a price, the currency or a meter does', () => {
    const labels = [
      versionAt(1),
      versionAt(3),
      versionAt(1, { currency: 'EUR' }),
      versionAt(1, { meters: { search: { perUnit: 1 } } }),
    ]
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels[0]).toMatch(/^sha256:[0-9a-f]{12}$/u)
  })

  it('stays the same when only the order or a spelled-out default differs', () => {
    const reordered = staticPriceSheet({
      meters: {},
      currency: 'USD',
      prices: { 'acme/big': { outputPerMillion: 2, inputPerMillion: 1 } },
    })
    expect(reordered.version).toBe(versionAt(1))
  })
})

describe('priceUsage', () => {
  it('multiplies through the sheet and stamps the version that did it', () => {
    const figure = priceUsage(USAGE, SHEET, MODEL)
    expect(figure).toStrictEqual({
      state: 'priced',
      priceSheetVersion: '2026-08-01',
      currency: 'USD',
      amount: 4.5,
      breakdown: { input: 3, output: 1.5 },
    })
  })

  it('refuses to price a model the sheet has never heard of', () => {
    const figure = priceUsage(USAGE, SHEET, { providerId: 'anthropic', model: 'claude-opus-9' })
    // Named, and with the sheet stamped, so "which sheet had no entry" stays
    // answerable. A prefix match here is how a new model would silently get
    // last year's price.
    expect(figure).toStrictEqual({
      state: 'unpriced',
      reason: 'no-entry',
      priceSheetVersion: '2026-08-01',
    })
  })

  it('refuses the whole figure when a field that was used has no rate', () => {
    const figure = priceUsage({ ...USAGE, cacheWriteTokens: 500 }, SHEET, MODEL)
    // Charging cache writes at the input rate overbills and dropping them
    // underbills. Either way the number would look whole and not be.
    expect(figure).toStrictEqual({
      state: 'unpriced',
      reason: 'missing-rate',
      priceSheetVersion: '2026-08-01',
      field: 'cacheWriteTokens',
    })
  })

  it('prices a field that is present and zero, because there is nothing to charge', () => {
    const figure = priceUsage({ ...USAGE, cacheWriteTokens: 0 }, SHEET, MODEL)
    expect(figure.state).toBe('priced')
  })

  it('says so rather than guessing when there is no sheet at all', () => {
    expect(priceUsage(USAGE, undefined, MODEL)).toStrictEqual({
      state: 'unpriced',
      reason: 'no-price-sheet',
    })
  })

  it('separates "nothing to price" from "nothing said which model"', () => {
    expect(priceUsage(undefined, SHEET, MODEL)).toMatchObject({ reason: 'no-usage' })
    expect(priceUsage(USAGE, SHEET, undefined)).toMatchObject({ reason: 'unknown-model' })
  })
})

describe('priceSpend', () => {
  const metered = staticPriceSheet({
    version: 'v2',
    prices: {},
    meters: { 'search/query': { perUnit: 0.01 }, 'maps/geocode': { perUnit: 0.005 } },
  })

  it('prices each meter by name and adds them up', () => {
    const figure = priceSpend(
      [
        { meter: 'search/query', quantity: 3 },
        { meter: 'maps/geocode', quantity: 2 },
      ],
      metered,
    )
    expect(figure).toMatchObject({ state: 'priced', priceSheetVersion: 'v2', currency: 'USD' })
    if (figure.state !== 'priced') throw new Error('not priced')
    expect(figure.amount).toBeCloseTo(0.04)
    expect(figure.breakdown.input).toBe(0)
  })

  it('refuses the whole figure when one meter has no rate', () => {
    expect(
      priceSpend(
        [
          { meter: 'search/query', quantity: 1 },
          { meter: 'translate/chars', quantity: 900 },
        ],
        metered,
      ),
    ).toStrictEqual({
      state: 'unpriced',
      reason: 'missing-rate',
      priceSheetVersion: 'v2',
      field: 'translate/chars',
    })
  })

  it('reads a sheet written before meters existed as one with no rates', () => {
    const old: PriceSheet = { version: 'v0', currency: 'USD', priceFor: () => undefined }
    expect(priceSpend([{ meter: 'search/query', quantity: 1 }], old)).toMatchObject({
      reason: 'missing-rate',
    })
    expect(priceSpend([{ meter: 'search/query', quantity: 1 }], undefined)).toStrictEqual({
      state: 'unpriced',
      reason: 'no-price-sheet',
    })
  })
})
