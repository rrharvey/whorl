/**
 * Images and files, sent to the real Messages API.
 *
 * Each test sends a file that holds a word no model could guess and passes
 * only when the reply names it, so a pass means the model read the file.
 *
 * `pnpm test:live` runs this. Without `ANTHROPIC_API_KEY` or
 * `CLAUDE_API_KEY`, it skips.
 */

import { defineAgent, startConversation, tool } from '@rharvey/whorl'
import { wordPdf, wordPng } from '@rharvey/whorl-testing/advanced'
import { describe, expect, it } from 'vitest'
import { anthropicProvider } from './provider.js'
import { DEFAULT_MODEL } from './render.js'

const KEY = process.env['ANTHROPIC_API_KEY'] ?? process.env['CLAUDE_API_KEY']

const reader = defineAgent({
  model: DEFAULT_MODEL,
  systemPrompt: 'Answer with the single word asked for, in capital letters, and nothing else.',
  modelSettings: { maxOutputTokens: 2000, effort: 'low' },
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

  it('reads a word in an image a tool returned', async () => {
    const showCard = tool({
      name: 'show_card',
      description: 'Shows the card the user is holding, as an image.',
      inputSchema: { type: 'object', properties: {} },
      run: () => ({
        content: 'The card is attached.',
        files: [{ data: wordPng('OTTER'), mediaType: 'image/png', name: 'card.png' }],
      }),
    })
    const chat = await startConversation({ ...reader, tools: [showCard] }, provider)
    const reply = await chat.send('Call show_card, then tell me the word drawn on the card.')
    await chat.close()
    expect(reply.result.status).toBe('completed')
    expect(reply.text.toUpperCase()).toContain('OTTER')
  })
})
