import {
  DEFAULT_POLICY,
  inlineText,
  type Guardrail,
  type ModelAdapter,
  type ProposalHook,
  type Renderer,
  type Resolver,
  type TurnRequest,
} from '../run/index.js'
import { contentLabel } from '../run/content.js'
import type { SlotDeclaration } from '../slots/index.js'
import { describe, expect, it } from 'vitest'
import {
  agentRunOptions,
  defineAgent,
  type AgentDefinitionOptions,
  type AgentRunOptions,
} from './definition.js'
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

// A notes app: the open note is a reference the resolver reads, and a hook
// puts the note the user last opened into the slot before every step.
const OPEN_NOTE: SlotDeclaration = {
  name: 'open-note',
  shape: 'register',
  member: 'ref',
  resolver: 'notes',
  scope: 'conversation',
  addBy: ['system'],
  removeBy: ['system'],
  onRemoved: 'silent',
}

const NOTES: Resolver = {
  id: 'notes',
  version: '1',
  resolve: (ref) => Promise.resolve(inlineText(`the text of ${ref}`)),
}

const LOAD_OPEN_NOTE: ProposalHook = {
  id: 'load-open-note',
  version: '1',
  run: async (context) => {
    await context.propose({
      op: 'state.set',
      slot: 'open-note',
      scope: 'conversation',
      initiator: 'system',
      member: { kind: 'ref', ref: 'note_1', versionId: 'v1' },
    })
  },
}

const ALLOW_ALL: Guardrail = {
  id: 'allow-all',
  version: '1',
  check: () => ({ verdict: 'allow' }),
}

const ROUTE_ON_SMALL_MODEL = (): { model: string } => ({ model: 'small-model' })

const label = (systemPrompt: string): string =>
  defineAgent({ model: 'm', systemPrompt }).systemPromptVersion

describe('defineAgent', () => {
  it('labels the prompt from its text, and fills in the model settings and budget defaults', () => {
    const weather = defineAgent({ model: 'big-model', systemPrompt: 'Answer about weather.' })
    expect(weather).toEqual({
      model: 'big-model',
      systemPrompt: 'Answer about weather.',
      systemPromptVersion: contentLabel('Answer about weather.'),
      tools: [],
      modelSettings: { maxOutputTokens: 4096, effort: 'low' },
      budgetLimit: 200_000,
      slots: [],
      slotBlockPosition: 'after',
      dataNotice: true,
      resolvers: [],
      hooks: [],
      guardrails: [],
      skills: [],
      skillLimit: 4,
      assembly: {},
    })
    expect(Object.isFrozen(weather)).toBe(true)
  })

  it('gives an edited prompt a new label, and the same prompt the same one', () => {
    expect(label('Be brief.')).toMatch(/^sha256:[0-9a-f]{12}$/u)
    expect(label('Be brief.')).toBe(label('Be brief.'))
    expect(label('Be brief.')).not.toBe(label('Be brief!'))
  })

  it('keeps every field a host sets', () => {
    const weather = defineAgent({
      model: 'big-model',
      systemPrompt: 'Answer about weather.',
      systemPromptVersion: 'weather@2',
      tools: [getForecast],
      modelSettings: { maxOutputTokens: 256, effort: 'high' },
      stepSettings: ROUTE_ON_SMALL_MODEL,
      maxSteps: 4,
      budgetLimit: 50_000,
      slotBlockPosition: 'before',
    })
    expect(weather.systemPromptVersion).toBe('weather@2')
    expect(weather.tools).toEqual([getForecast])
    expect(weather.stepSettings).toBe(ROUTE_ON_SMALL_MODEL)
    expect(weather.maxSteps).toBe(4)
    expect(weather.budgetLimit).toBe(50_000)
    expect(weather.slotBlockPosition).toBe('before')
  })

  it('turns the data notice off when the host asks', () => {
    const weather = defineAgent({ model: 'm', systemPrompt: 'p', dataNotice: false })
    expect(weather.dataNotice).toBe(false)
    expect(agentRunOptions(weather, PROVIDER).assembly.dataNotice).toBe(false)
  })

  it('throws on a data notice setting that is not a boolean', () => {
    const options: unknown = { model: 'm', systemPrompt: 'p', dataNotice: 'off' }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the bad value is the point
    expect(() => defineAgent(options as AgentDefinitionOptions)).toThrow(
      /dataNotice must be a boolean, got "off"/,
    )
  })

  it('refuses host trust on a slot the user can add to', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        slots: [
          {
            name: 'notes',
            shape: 'set',
            member: 'value',
            scope: 'conversation',
            addBy: ['user'],
            removeBy: ['user'],
            onRemoved: 'silent',
            trust: 'host',
          },
        ],
      }),
    ).toThrow(/trust must be external when addBy lets the user or the model add members/)
  })

  it('throws on a slot position it does not know', () => {
    // The kind of value a plain JavaScript config file can hold.
    const options: unknown = { model: 'm', systemPrompt: 'p', slotBlockPosition: 'first' }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the bad value is the point
    expect(() => defineAgent(options as AgentDefinitionOptions)).toThrow(
      /slotBlockPosition must be 'after' or 'before', got "first"/,
    )
  })

  it('throws on a position a single slot does not know', () => {
    const slot: unknown = {
      name: 'profile',
      shape: 'register',
      member: 'value',
      scope: 'conversation',
      addBy: ['system'],
      removeBy: ['system'],
      onRemoved: 'silent',
      position: 'first',
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the bad value is the point
    const options = { model: 'm', systemPrompt: 'p', slots: [slot] } as AgentDefinitionOptions
    expect(() => defineAgent(options)).toThrow(/position must be one of: before, after/)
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

  it('throws on a strict tool with an open object', () => {
    // The schema has `properties` but no `additionalProperties: false`, which
    // every provider's strict mode refuses.
    const strictForecast = tool({
      name: 'get_forecast',
      description: 'The forecast for a city.',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
      strict: true,
      run: () => 'sunny',
    })
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', tools: [strictForecast] })).toThrow(
      /strict tool get_forecast has an open object/,
    )
  })

  it('throws on a step ceiling below one', () => {
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', maxSteps: 0 })).toThrow(RangeError)
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', maxSteps: 1.5 })).toThrow(RangeError)
  })

  it('throws on a tool concurrency below one, and hands a valid one to the run', () => {
    expect(() => defineAgent({ model: 'm', systemPrompt: 'p', toolConcurrency: 0 })).toThrow(
      RangeError,
    )
    const weather = defineAgent({ model: 'm', systemPrompt: 'p', toolConcurrency: 2 })
    expect(agentRunOptions(weather, PROVIDER).assembly.toolConcurrency).toBe(2)
  })

  it('hands its own policy and assembly settings to the run', () => {
    const policy = { ...DEFAULT_POLICY, id: 'test/custom' }
    const weather = defineAgent({
      model: 'm',
      systemPrompt: 'p',
      budgetLimit: 50_000,
      policy,
      assembly: { includeDate: false, headroom: 0.2 },
    })
    const options = agentRunOptions(weather, PROVIDER)
    expect(options.policy).toBe(policy)
    expect(options.assembly).toMatchObject({
      includeDate: false,
      headroom: 0.2,
      budgetLimit: 50_000,
    })
  })

  it('hands no policy to the run when it sets none', () => {
    const weather = defineAgent({ model: 'm', systemPrompt: 'p' })
    expect('policy' in agentRunOptions(weather, PROVIDER)).toBe(false)
  })
})

describe('defineAgent with slots', () => {
  it('keeps the slots, resolvers, hooks and guardrail it is given', () => {
    const notes = defineAgent({
      model: 'big-model',
      systemPrompt: 'Help with notes.',
      slots: [OPEN_NOTE],
      resolvers: [NOTES],
      hooks: [LOAD_OPEN_NOTE],
      guardrail: ALLOW_ALL,
    })
    expect(notes.slots).toEqual([OPEN_NOTE])
    expect(notes.resolvers).toEqual([NOTES])
    expect(notes.hooks).toEqual([LOAD_OPEN_NOTE])
    // The single `guardrail` is read as a list of one.
    expect(notes.guardrails).toStrictEqual([ALLOW_ALL])
  })

  it('keeps a list of guardrails in the order given', () => {
    const second = { ...ALLOW_ALL, id: 'second' }
    const notes = defineAgent({ model: 'm', systemPrompt: 'p', guardrails: [second, ALLOW_ALL] })
    expect(notes.guardrails).toStrictEqual([second, ALLOW_ALL])
    expect(agentRunOptions(notes, PROVIDER).guardrails).toStrictEqual([second, ALLOW_ALL])
  })

  it('throws when both guardrails and guardrail are set', () => {
    expect(() =>
      defineAgent({ model: 'm', systemPrompt: 'p', guardrails: [ALLOW_ALL], guardrail: ALLOW_ALL }),
    ).toThrow('set guardrails or guardrail, not both')
  })

  it('throws on two guardrails with one id', () => {
    expect(() =>
      defineAgent({ model: 'm', systemPrompt: 'p', guardrails: [ALLOW_ALL, ALLOW_ALL] }),
    ).toThrow(`two guardrails are declared with the id ${ALLOW_ALL.id}`)
  })

  it('has no guardrails, and hands none on, when none are set', () => {
    const plain = defineAgent({ model: 'm', systemPrompt: 'p' })
    expect(plain.guardrails).toStrictEqual([])
    expect('guardrails' in agentRunOptions(plain, PROVIDER)).toBe(false)
  })

  it('throws when a ref slot names a resolver the definition lacks', () => {
    expect(() =>
      defineAgent({ model: 'big-model', systemPrompt: 'Help.', slots: [OPEN_NOTE] }),
    ).toThrow('slot "open-note" names resolver "notes", and no resolver in `resolvers` has that id')
  })

  it('names a misspelled field in a slot declaration', () => {
    // A plain JavaScript config file can hold this. Only the cast lets TypeScript write it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const misspelled = { ...OPEN_NOTE, onRemove: 'silent' } as unknown as SlotDeclaration
    expect(() =>
      defineAgent({
        model: 'big-model',
        systemPrompt: 'Help.',
        slots: [misspelled],
        resolvers: [NOTES],
      }),
    ).toThrow('slot "open-note": unknown field: onRemove')
  })

  it('throws on two slots with one name', () => {
    expect(() =>
      defineAgent({
        model: 'big-model',
        systemPrompt: 'Help.',
        slots: [OPEN_NOTE, OPEN_NOTE],
        resolvers: [NOTES],
      }),
    ).toThrow('two slots are declared with the same name: open-note')
  })

  it('throws on two resolvers or two hooks with one id', () => {
    expect(() =>
      defineAgent({ model: 'big-model', systemPrompt: 'Help.', resolvers: [NOTES, NOTES] }),
    ).toThrow('two resolvers are declared with the same id: notes')
    expect(() =>
      defineAgent({
        model: 'big-model',
        systemPrompt: 'Help.',
        hooks: [LOAD_OPEN_NOTE, LOAD_OPEN_NOTE],
      }),
    ).toThrow('two proposal hooks are declared with the same id: load-open-note')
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
      slotBlockPosition: 'after',
      dataNotice: true,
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
    expect(options).not.toHaveProperty('slots')
    expect(options).not.toHaveProperty('hooks')
    expect(options).not.toHaveProperty('guardrail')
    expect(options.assembly).not.toHaveProperty('maxSteps')
  })

  it('hands on the slots with their resolvers, the hooks, and the guardrail', () => {
    const notes = defineAgent({
      model: 'm',
      systemPrompt: 'p',
      slots: [OPEN_NOTE],
      resolvers: [NOTES],
      hooks: [LOAD_OPEN_NOTE],
      guardrail: ALLOW_ALL,
    })
    const options = agentRunOptions(notes, PROVIDER)
    expect(options.slots?.declarations).toEqual([OPEN_NOTE])
    expect(options.slots?.resolvers?.get('notes')).toBe(NOTES)
    expect(options.hooks?.hooks).toEqual([LOAD_OPEN_NOTE])
    expect(options.guardrails).toStrictEqual([ALLOW_ALL])
  })

  it('hands on where the slots go', () => {
    const notes = defineAgent({
      model: 'm',
      systemPrompt: 'p',
      slots: [OPEN_NOTE],
      resolvers: [NOTES],
      slotBlockPosition: 'before',
    })
    expect(agentRunOptions(notes, PROVIDER).assembly.slotBlockPosition).toBe('before')
  })

  it('fits the fields runTurn takes under the same names', () => {
    // A compile-time check: if `runTurn` renames or retypes one of these
    // fields, this assignment stops type-checking.
    // The skills a person may call are for the host, and a turn never reads them.
    const fits: Pick<
      TurnRequest,
      Exclude<keyof AgentRunOptions, 'callableSkills'>
    > = agentRunOptions(defineAgent({ model: 'm', systemPrompt: 'p' }), PROVIDER)
    expect(fits.model).toBe('m')
  })
})
