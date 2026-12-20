import { ModelStreamError } from '@rrharvey/whorl-run'
import { scriptedModel } from '@rrharvey/whorl-run/testing'
import { describe, expect, it } from 'vitest'
import { startConversation } from './conversation.js'
import { defineAgent } from './definition.js'
import { tool } from './tool.js'

const getForecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  run: ({ city }) => `sunny in ${String(city)}`,
})

const weather = defineAgent({
  model: 'scripted-1',
  systemPrompt: 'Answer weather questions.',
  tools: [getForecast],
})

describe('startConversation', () => {
  it('answers two messages in one conversation', async () => {
    const model = scriptedModel([{ text: 'Hello.' }, { text: 'Still here.' }])
    const chat = await startConversation(weather, model)
    expect((await chat.send('hi')).text).toBe('Hello.')
    expect((await chat.send('are you there?')).text).toBe('Still here.')
    await chat.close()
    expect(model.requests[1]?.messages.map((message) => message.text)).toContain('hi')
  })

  it('runs the tools the model asks for before it answers', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] },
      (request) => ({ text: `The tool said: ${request.messages.at(-1)?.text ?? ''}` }),
    ])
    const chat = await startConversation(weather, model)
    const reply = await chat.send('Lisbon?')
    await chat.close()
    expect(reply.text).toBe('The tool said: sunny in Lisbon')
    expect(reply.result.ok).toBe(true)
    expect(reply.runId).toMatch(/^run_/)
  })

  it('reports a failed run with no text and the reason in its result', async () => {
    const failing = scriptedModel()
    const broken = {
      renderer: failing.renderer,
      adapter: {
        providerId: 'scripted',
        send: () =>
          Promise.reject(
            new ModelStreamError('offline', 'the provider is down', { parts: [], deltaCount: 0 }),
          ),
      },
    }
    const chat = await startConversation(weather, broken)
    const reply = await chat.send('hi')
    await chat.close()
    expect(reply.text).toBe('')
    expect(reply.result.ok).toBe(false)
  })
})
