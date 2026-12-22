/**
 * Images and files, sent to the real Responses API and to a real Chat
 * Completions host.
 *
 * Each test sends a file that holds a word no model could guess and passes
 * only when the reply names it, so a pass means the model read the file.
 *
 * `pnpm test:live` runs this. The Responses tests need `OPENAI_API_KEY`. The
 * Chat Completions tests reach the host `chat.live.test.ts` names, through
 * `WHORL_CHAT_BASE_URL`, `WHORL_CHAT_MODEL` and `WHORL_CHAT_API_KEY`, and
 * skip without a reachable one.
 */

import { defineAgent, startConversation, tool } from '@rharvey/whorl'
import type { ModelProvider } from '@rharvey/whorl/run'
import { wordPdf, wordPng } from '@rharvey/whorl-testing/advanced'
import { describe, expect, it } from 'vitest'
import { chatCompletionsProvider, openaiProvider } from './provider.js'
import { DEFAULT_MODEL } from './render.js'

const OPENAI_KEY = process.env['OPENAI_API_KEY']
const OPENAI = 'https://api.openai.com/v1'
const CHAT_BASE_URL = process.env['WHORL_CHAT_BASE_URL'] ?? OPENAI
// Not `gpt-4.1-mini`, the tool test's default: it sees the image but cannot
// read block letters.
const CHAT_MODEL = process.env['WHORL_CHAT_MODEL'] ?? 'gpt-4.1'
const CHAT_KEY =
  process.env['WHORL_CHAT_API_KEY'] ?? (CHAT_BASE_URL === OPENAI ? OPENAI_KEY : undefined)
const CHAT_REACHABLE = CHAT_BASE_URL !== OPENAI || CHAT_KEY !== undefined

const INSTRUCTION = 'Answer with the single word asked for, in capital letters, and nothing else.'

/** Sends one file and returns the reply's text, upper-cased. */
async function ask(
  provider: ModelProvider,
  model: string,
  question: string,
  file: { readonly data: Uint8Array; readonly mediaType: string; readonly name: string },
): Promise<string> {
  const reader = defineAgent({
    model,
    systemPrompt: INSTRUCTION,
    modelSettings: { maxOutputTokens: 2000 },
  })
  const chat = await startConversation(reader, provider)
  try {
    const reply = await chat.send(question, { files: [file] })
    expect(reply.result).toMatchObject({ status: 'completed' })
    return reply.text.toUpperCase()
  } finally {
    await chat.close()
  }
}

/** Asks the model to call a tool that returns a card with a word drawn on it. */
async function askTool(provider: ModelProvider, model: string): Promise<string> {
  const showCard = tool({
    name: 'show_card',
    description: 'Shows the card the user is holding, as an image.',
    inputSchema: { type: 'object', properties: {} },
    run: () => ({
      content: 'The card is attached.',
      files: [{ data: wordPng('OTTER'), mediaType: 'image/png', name: 'card.png' }],
    }),
  })
  const reader = defineAgent({
    model,
    systemPrompt: INSTRUCTION,
    modelSettings: { maxOutputTokens: 2000 },
    tools: [showCard],
  })
  const chat = await startConversation(reader, provider)
  try {
    const reply = await chat.send('Call show_card, then tell me the word drawn on the card.')
    expect(reply.result).toMatchObject({ status: 'completed' })
    return reply.text.toUpperCase()
  } finally {
    await chat.close()
  }
}

const PNG = { data: wordPng('ZEBRA'), mediaType: 'image/png', name: 'word.png' }
const PDF = { data: wordPdf('Brigantine'), mediaType: 'application/pdf', name: 'word.pdf' }

describe.skipIf(OPENAI_KEY === undefined)('images and files on the Responses API', () => {
  const provider = openaiProvider(OPENAI_KEY === undefined ? {} : { apiKey: OPENAI_KEY })

  it('reads a word drawn in a PNG', async () => {
    expect(await ask(provider, DEFAULT_MODEL, 'What word is drawn in this image?', PNG)).toContain(
      'ZEBRA',
    )
  })

  it('reads a word written in a PDF', async () => {
    expect(
      await ask(provider, DEFAULT_MODEL, 'What is the secret word in this document?', PDF),
    ).toContain('BRIGANTINE')
  })

  it('reads a word in an image a tool returned', async () => {
    expect(await askTool(provider, DEFAULT_MODEL)).toContain('OTTER')
  })
})

describe.skipIf(!CHAT_REACHABLE)('images and files on a Chat Completions host', () => {
  const provider = chatCompletionsProvider({
    providerId: 'live-host',
    baseURL: CHAT_BASE_URL,
    ...(CHAT_KEY === undefined ? {} : { apiKey: CHAT_KEY }),
  })

  it('reads a word drawn in a PNG', async () => {
    expect(await ask(provider, CHAT_MODEL, 'What word is drawn in this image?', PNG)).toContain(
      'ZEBRA',
    )
  })

  it('reads a word written in a PDF', async () => {
    expect(
      await ask(provider, CHAT_MODEL, 'What is the secret word in this document?', PDF),
    ).toContain('BRIGANTINE')
  })

  it('reads a word in an image a tool returned', async () => {
    expect(await askTool(provider, CHAT_MODEL)).toContain('OTTER')
  })
})
