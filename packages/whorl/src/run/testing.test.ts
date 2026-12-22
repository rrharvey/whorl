import { describe, expect, it } from 'vitest'
import { scriptedModel, type ScriptStep } from './testing.js'
import type { RenderInput } from './render.js'

const INPUT: RenderInput = {
  model: 'scripted-1',
  blocks: [
    { role: 'system', parts: [{ kind: 'text', text: 'Answer about weather.' }] },
    { role: 'user', parts: [{ kind: 'text', text: 'Lisbon' }] },
  ],
  modelSettings: { maxOutputTokens: 64 },
  tools: [{ name: 'get_forecast', description: 'The forecast.', inputSchema: {} }],
}

async function answer(steps: ScriptStep | readonly ScriptStep[], calls = 1) {
  const model = scriptedModel(steps)
  const responses = []
  for (let call = 0; call < calls; call += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- calls run in order, as a turn's steps do
    responses.push(await model.adapter.send(model.renderer.render(INPUT), {}))
  }
  return { model, responses }
}

describe('scriptedModel', () => {
  it('answers with hi there when the script is empty', async () => {
    const { responses } = await answer({})
    expect(responses[0]?.parts[0]).toMatchObject({ kind: 'inline', data: 'hi there' })
    expect(responses[0]?.stopReason).toBe('end')
  })

  it('asks for the scripted tool calls, then answers, then repeats the last step', async () => {
    const { responses } = await answer(
      [{ calls: [{ name: 'get_forecast', arguments: { city: 'Lisbon' } }] }, { text: 'Sunny.' }],
      3,
    )
    expect(responses[0]?.stopReason).toBe('tool-use')
    expect(responses[0]?.toolCalls?.[0]).toMatchObject({
      name: 'get_forecast',
      arguments: { kind: 'inline', data: '{"city":"Lisbon"}' },
    })
    expect(responses[1]?.parts[0]).toMatchObject({ data: 'Sunny.' })
    expect(responses[2]?.parts[0]).toMatchObject({ data: 'Sunny.' })
  })

  it('hands a script function the request as messages and tool names', async () => {
    const { model, responses } = await answer((request) => ({
      text: `${request.messages.at(-1)?.text ?? ''} with ${request.tools.join(', ')}`,
    }))
    expect(responses[0]?.parts[0]).toMatchObject({ data: 'Lisbon with get_forecast' })
    expect(model.requests).toStrictEqual([
      {
        call: 0,
        model: 'scripted-1',
        messages: [
          { role: 'system', text: 'Answer about weather.' },
          { role: 'user', text: 'Lisbon' },
        ],
        tools: ['get_forecast'],
      },
    ])
  })
})
