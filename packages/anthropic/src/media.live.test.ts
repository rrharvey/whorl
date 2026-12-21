/**
 * Images and files, sent to the real Messages API.
 *
 * Each test sends a file that holds a word no model could guess and passes
 * only when the reply names it, so a pass means the model read the file.
 *
 * `pnpm test:live` runs this. Without `ANTHROPIC_API_KEY` or
 * `CLAUDE_API_KEY`, it skips.
 */

import { defineAgent, startConversation } from '@rharvey/whorl'
import { wordPdf, wordPng } from '@rharvey/whorl-testing/advanced'
import { describe, expect, it } from 'vitest'
import { anthropicProvider } from './provider.js'
import { DEFAULT_MODEL } from './render.js'

const KEY = process.env['ANTHROPIC_API_KEY'] ?? process.env['CLAUDE_API_KEY']

const reader = defineAgent({
  model: DEFAULT_MODEL,
  systemPrompt: 'Answer with the single word asked for, in capital letters, and nothing else.',
  sampling: { maxOutputTokens: 2000, effort: 'low' },
})

describe.skipIf(KEY === undefined)('images and files on Anthropic', () => {
  const provider = anthropicProvider(KEY === undefined ? {} : { apiKey: KEY })

  it('reads a word drawn in a PNG', async () => {
    const chat = await startConversation(reader, provider)
    const reply = await chat.send('What word is drawn in this image?', {
      files: [{ data: wordPng('ZEBRA'), mediaType: 'image/png', name: 'word.png' }],
    })
    await chat.close()
    expect(reply.result.status).toBe('completed')
    expect(reply.text.toUpperCase()).toContain('ZEBRA')
  })

  it('reads a word written in a PDF', async () => {
    const chat = await startConversation(reader, provider)
    const reply = await chat.send('What is the secret word in this document?', {
      files: [{ data: wordPdf('Brigantine'), mediaType: 'application/pdf', name: 'word.pdf' }],
    })
    await chat.close()
    expect(reply.result.status).toBe('completed')
    expect(reply.text.toUpperCase()).toContain('BRIGANTINE')
  })
})
