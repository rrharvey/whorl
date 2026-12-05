import { runId } from '@rrharvey/whorl-events'
import { describe, expect, it } from 'vitest'
import { priceHostRecord } from './host-cost.js'
import type { HostRecord } from './host-record.js'
import { staticPriceSheet } from './price.js'

// A weather tool's outside calls: a small model that writes the summary, and a
// paid forecast search billed per query.
const SHEET = staticPriceSheet({
  version: '2026-11-01',
  prices: {
    'acme/summary-small': { inputPerMillion: 1, outputPerMillion: 4 },
  },
  meters: {
    'forecast-query': { perUnit: 0.002 },
  },
})

const BASE: HostRecord = {
  id: 'rec-1',
  ts: 1_000,
  runId: runId('run-1'),
  toolCallId: 'call-1',
  kind: 'model',
  label: 'forecast summary',
}

const MODEL_USAGE = {
  providerId: 'acme',
  model: 'summary-small',
  usage: { inputTokens: 1_000_000, outputTokens: 250_000 },
}

describe('priceHostRecord', () => {
  it('prices token counts through the sheet and stamps its version', () => {
    expect(priceHostRecord({ ...BASE, modelUsage: MODEL_USAGE }, SHEET)).toStrictEqual({
      basis: 'priced',
      figure: {
        state: 'priced',
        priceSheetVersion: '2026-11-01',
        currency: 'USD',
        amount: 2,
        breakdown: { input: 1, output: 1 },
      },
    })
  })

  it('prices metered quantities through the sheet', () => {
    const record: HostRecord = {
      ...BASE,
      kind: 'search',
      spend: [{ meter: 'forecast-query', quantity: 3 }],
    }
    const cost = priceHostRecord(record, SHEET)
    expect(cost.basis).toBe('priced')
    if (cost.basis !== 'priced') return
    expect(cost.figure.amount).toBeCloseTo(0.006)
    expect(cost.figure.breakdown.meters?.['forecast-query']).toBeCloseTo(0.006)
  })

  it('adds tokens and meters on one record into one figure', () => {
    const record: HostRecord = {
      ...BASE,
      modelUsage: MODEL_USAGE,
      spend: [{ meter: 'forecast-query', quantity: 1 }],
    }
    const cost = priceHostRecord(record, SHEET)
    expect(cost.basis).toBe('priced')
    if (cost.basis !== 'priced') return
    expect(cost.figure.amount).toBeCloseTo(2.002)
    expect(cost.figure.breakdown.input).toBe(1)
    expect(cost.figure.breakdown.output).toBe(1)
    expect(cost.figure.breakdown.meters).toStrictEqual({ 'forecast-query': 0.002 })
  })

  it('lets the sheet win over a stated amount when it can price everything', () => {
    // Tokens are facts. A new sheet reprices the record, and the host's own
    // figure from the day of the call does not hold it in place.
    const cost = priceHostRecord({ ...BASE, modelUsage: MODEL_USAGE, costUsd: 9 }, SHEET)
    expect(cost.basis).toBe('priced')
  })

  it('falls back to a stated amount and keeps the reason the sheet failed', () => {
    const record: HostRecord = {
      ...BASE,
      modelUsage: { ...MODEL_USAGE, model: 'summary-large' },
      costUsd: 0.5,
    }
    expect(priceHostRecord(record, SHEET)).toStrictEqual({
      basis: 'stated',
      currency: 'USD',
      amount: 0.5,
      unpriced: { state: 'unpriced', reason: 'no-entry', priceSheetVersion: '2026-11-01' },
    })
  })

  it('reads unpriced, with the reason, when the sheet fails and nothing was stated', () => {
    const record: HostRecord = { ...BASE, spend: [{ meter: 'radar-tile', quantity: 2 }] }
    expect(priceHostRecord(record, SHEET)).toStrictEqual({
      basis: 'unpriced',
      figure: {
        state: 'unpriced',
        reason: 'missing-rate',
        priceSheetVersion: '2026-11-01',
        field: 'radar-tile',
      },
    })
  })

  it('takes a stated amount as stated when the record carries nothing else', () => {
    expect(priceHostRecord({ ...BASE, costUsd: 0.01 }, SHEET)).toStrictEqual({
      basis: 'stated',
      currency: 'USD',
      amount: 0.01,
    })
  })

  it('reads none when the record carries nothing to price', () => {
    expect(priceHostRecord(BASE, SHEET)).toStrictEqual({ basis: 'none' })
  })

  it('refuses tokens and meters whole when one meter has no rate', () => {
    // The model call alone would price. Pricing it and dropping the search
    // would make a part look like the whole.
    const record: HostRecord = {
      ...BASE,
      modelUsage: MODEL_USAGE,
      spend: [
        { meter: 'forecast-query', quantity: 1 },
        { meter: 'radar-tile', quantity: 1 },
      ],
    }
    const cost = priceHostRecord(record, SHEET)
    expect(cost).toStrictEqual({
      basis: 'unpriced',
      figure: {
        state: 'unpriced',
        reason: 'missing-rate',
        priceSheetVersion: '2026-11-01',
        field: 'radar-tile',
      },
    })
  })

  it('refuses tokens and meters whole when one token rate is missing', () => {
    const record: HostRecord = {
      ...BASE,
      modelUsage: { ...MODEL_USAGE, usage: { ...MODEL_USAGE.usage, cacheReadTokens: 10 } },
      spend: [{ meter: 'forecast-query', quantity: 1 }],
    }
    expect(priceHostRecord(record, SHEET)).toStrictEqual({
      basis: 'unpriced',
      figure: {
        state: 'unpriced',
        reason: 'missing-rate',
        priceSheetVersion: '2026-11-01',
        field: 'cacheReadTokens',
      },
    })
  })

  describe('with no price sheet', () => {
    it('reads unpriced for line items, naming the missing sheet', () => {
      expect(priceHostRecord({ ...BASE, modelUsage: MODEL_USAGE }, undefined)).toStrictEqual({
        basis: 'unpriced',
        figure: { state: 'unpriced', reason: 'no-price-sheet' },
      })
    })

    it('still shows what the host stated', () => {
      expect(
        priceHostRecord({ ...BASE, modelUsage: MODEL_USAGE, costUsd: 0.25 }, undefined),
      ).toStrictEqual({
        basis: 'stated',
        currency: 'USD',
        amount: 0.25,
        unpriced: { state: 'unpriced', reason: 'no-price-sheet' },
      })
    })
  })

  it('reports a stated amount in US dollars under a sheet in another currency', () => {
    // Whether a dollar amount may join a euro total is the reader's call. The
    // record says what it is and converts nothing.
    const euros = staticPriceSheet({ version: 'eu-1', currency: 'EUR', prices: {} })
    expect(priceHostRecord({ ...BASE, costUsd: 0.4 }, euros)).toStrictEqual({
      basis: 'stated',
      currency: 'USD',
      amount: 0.4,
    })
  })
})
