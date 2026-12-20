import { ModelStreamError } from '@rrharvey/whorl-run'
import { scriptedModel } from '@rrharvey/whorl-run/testing'
import { describe, expect, it } from 'vitest'
import { startConversation } from './conversation.js'
import { agentRunOptions, defineAgent } from './definition.js'
import { clientTool, tool } from './tool.js'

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

describe('a client-side tool', () => {
  const confirm = clientTool({
    name: 'confirm',
    description: 'Asks the user to confirm an action.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' } } },
    suspensionTimeoutMs: 60_000,
  })
  const notes = defineAgent({
    model: 'scripted-1',
    systemPrompt: 'Take notes.',
    tools: [getForecast, confirm],
  })

  it('is offered after the server tools, in the definition order, and has no handler', () => {
    const options = agentRunOptions(notes, scriptedModel())
    expect(options.assembly.tools?.map((each) => each.name)).toStrictEqual([
      'get_forecast',
      'confirm',
    ])
    expect(options.assembly.tools?.[1]).toMatchObject({
      clientSide: true,
      suspensionTimeoutMs: 60_000,
    })
    expect(options.tools?.get('confirm')).toBeUndefined()
  })

  it('pauses the run, and the client answer carries it on', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'confirm', arguments: { question: 'Delete the note?' } }] },
      (request) => ({ text: `The user said ${request.messages.at(-1)?.text ?? ''}.` }),
    ])
    const chat = await startConversation(notes, model)
    const paused = await chat.send('Delete my note')
    if (paused.result.ok !== 'suspended') throw new Error('the run did not pause')
    const reply = await chat.answer(paused.runId, paused.result.toolCallId, { content: 'yes' })
    await chat.close()
    expect(reply.text).toBe('The user said yes.')
  })

  it('refuses a client tool with the name of a server tool', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        tools: [
          getForecast,
          clientTool({ name: 'get_forecast', description: 'd', inputSchema: {} }),
        ],
      }),
    ).toThrow(/two tools are declared with the name get_forecast/)
  })
})
