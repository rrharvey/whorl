import { describe, expect, it } from 'vitest'
import { openaiProvider } from './provider.js'
import { openaiRenderer } from './render.js'

describe('openaiProvider', () => {
  it('pairs the renderer with an adapter for the same provider', () => {
    const provider = openaiProvider({ apiKey: 'test-key' })
    expect(provider.renderer).toBe(openaiRenderer)
    expect(provider.adapter.providerId).toBe(openaiRenderer.providerId)
  })
})
