import type { ModelAdapter, Renderer, TurnRequest } from '@rrharvey/whorl-run'
import { describe, expect, it } from 'vitest'
import { agentRunOptions, defineAgent, type AgentRunOptions } from './definition.js'
import { tool } from './tool.js'

const PROVIDER: { renderer: Renderer; adapter: ModelAdapter } = {
  renderer: {
    providerId: 'fake',
    version: '1',
    render: () => {
      throw new Error('not called in these tests')
    },
  },
  adapter: {
    providerId: 'fake',
    send: () => {
      throw new Error('not called in these tests')
    },
  },
}

const getForecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  run: () => 'sunny',
})

const ROUTE_ON_SMALL_MODEL = (): { model: string } => ({ model: 'small-model' })

describe('defineAgent', () => {
  it('fills in the prompt version, sampling and budget defaults', () => {
    const weather = defineAgent({ model: 'big-model', systemPrompt: 'Answer about weather.' })
    expect(weather).toEqual({
      model: 'big-model',
      systemPrompt: 'Answer about weather.',
      systemPromptVersion: 'agent@1',
      tools: [],
      sampling: { maxOutputTokens: 1024, effort: 'low' },
      budgetLimit: 200_000,
    })
    expect(Object.isFrozen(weather)).toBe(true)
  })

  it('keeps every field a host sets', () => {
    const weather = defineAgent({
      model: 'big-model',
      systemPrompt: 'Answer about weather.',
      systemPromptVersion: 'weather@2',
      tools: [getForecast],
      sampling: { maxOutputTokens: 256, effort: 'high' },
      stepSettings: ROUTE_ON_SMALL_MODEL,
      maxSteps: 4,
      budgetLimit: 50_000,
    })
    expect(weather.systemPromptVersion).toBe('weather@2')
    expect(weather.tools).toEqual([getForecast])
    expect(weather.stepSettings).toBe(ROUTE_ON_SMALL_MODEL)
    expect(weather.maxSteps).toBe(4)
    expect(weather.budgetLimit).toBe(50_000)
  })

  it('makes a variant from a spread of an existing definition', () => {
    const weather = defineAgent({ model: 'big-model', systemPrompt: 'p', tools: [getForecast] })
    const cheaper = defineAgent({ ...weather, model: 'small-model' })
    expect(cheaper).toEqual({ ...weather, model: 'small-model' })
  })

  it('throws on two tools with one name', () => {
    expect(() =>
      defineAgent({ model: 'm', systemPrompt: 'p', tools: [getForecast, getForecast] }),
    ).toThrow(/two tools are declared with the name get_forecast/)
  })

  it('throws on a step ceiling below one', () => {
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', maxSteps: 0 })).toThrow(RangeError)
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', maxSteps: 1.5 })).toThrow(RangeError)
  })
})

describe('agentRunOptions', () => {
  it('builds the agent half of a run request', () => {
    const weather = defineAgent({
      model: 'big-model',
      systemPrompt: 'Answer about weather.',
      systemPromptVersion: 'weather@2',
      tools: [getForecast],
      stepSettings: ROUTE_ON_SMALL_MODEL,
      maxSteps: 4,
    })
    const options = agentRunOptions(weather, PROVIDER)
    expect(options.renderer).toBe(PROVIDER.renderer)
    expect(options.adapter).toBe(PROVIDER.adapter)
    expect(options.model).toBe('big-model')
    expect(options.stepSettings).toBe(ROUTE_ON_SMALL_MODEL)
    expect(options.assembly).toEqual({
      budgetLimit: 200_000,
      systemPrompt: { text: 'Answer about weather.', version: 'weather@2' },
      maxSteps: 4,
    })
    expect(options.tools?.get('get_forecast')).toBe(getForecast)
  })

  it('names the agent when the definition has a name', () => {
    const weather = defineAgent({ name: 'weather', model: 'm', systemPrompt: 'p' })
    expect(weather.name).toBe('weather')
    expect(agentRunOptions(weather, PROVIDER).agent).toBe('weather')
    expect(() => defineAgent({ name: ' ', model: 'm', systemPrompt: 'p' })).toThrow(RangeError)
  })

  it('leaves out tools, step settings and the step ceiling when the definition has none', () => {
    const options = agentRunOptions(defineAgent({ model: 'm', systemPrompt: 'p' }), PROVIDER)
    expect(options).not.toHaveProperty('agent')
    expect(options).not.toHaveProperty('tools')
    expect(options).not.toHaveProperty('stepSettings')
    expect(options.assembly).not.toHaveProperty('maxSteps')
  })

  it('fits the fields runTurn takes under the same names', () => {
    // A compile-time check: if `runTurn` renames or retypes one of these
    // fields, this assignment stops type-checking.
    const fits: Pick<TurnRequest, keyof AgentRunOptions> = agentRunOptions(
      defineAgent({ model: 'm', systemPrompt: 'p' }),
      PROVIDER,
    )
    expect(fits.model).toBe('m')
  })
})
