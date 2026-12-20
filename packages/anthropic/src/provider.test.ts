import { describe, expect, it } from 'vitest'
import { anthropicProvider } from './provider.js'
import { anthropicRenderer } from './render.js'

describe('anthropicProvider', () => {
  it('pairs the renderer with an adapter for the same provider', () => {
    const provider = anthropicProvider({ apiKey: 'test-key' })
    expect(provider.renderer).toBe(anthropicRenderer)
    expect(provider.adapter.providerId).toBe(anthropicRenderer.providerId)
  })
})
