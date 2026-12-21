import { describe, expect, it } from 'vitest'
import { chatCompletionsProvider, openaiProvider } from './provider.js'
import { openaiRenderer } from './render.js'

describe('openaiProvider', () => {
  it('pairs the renderer with an adapter for the same provider', () => {
    const provider = openaiProvider({ apiKey: 'test-key' })
    expect(provider.renderer).toBe(openaiRenderer)
    expect(provider.adapter.providerId).toBe(openaiRenderer.providerId)
  })
})

describe('chatCompletionsProvider', () => {
  it('pairs a renderer and an adapter under the host name it is given', () => {
    const provider = chatCompletionsProvider({
      providerId: 'notes-host',
      baseURL: 'http://127.0.0.1:1/v1',
    })
    expect(provider.renderer.providerId).toBe('notes-host')
    expect(provider.adapter.providerId).toBe('notes-host')
  })

  it('hands the reply format to the renderer', () => {
    const provider = chatCompletionsProvider({
      providerId: 'notes-host',
      replyFormat: 'json-object',
    })
    expect(provider.renderer.version).toBe('openai/chat-completions+json-object@1')
  })
})
