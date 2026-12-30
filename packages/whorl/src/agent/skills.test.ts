import { conversationId, nodeId, principalId, runId, tenantId } from '../events/index.js'
import { inlineText, type ModelAdapter, type Renderer } from '../run/index.js'
import { markSkill } from '../run/skills.js'
import type { ToolContext, ToolHandler, ToolPathMessage, ToolResult } from '../tools/index.js'
import { describe, expect, it } from 'vitest'
import { agentRunOptions, defineAgent } from './definition.js'
import { skillTools, type Skill } from './skills.js'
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

const WIND_FILE = {
  path: 'wind-thresholds.md',
  description: 'Wind speeds at which common activities become unsafe',
  load: async (): Promise<string> => {
    await Promise.resolve()
    return 'Sailing: 25 knots.'
  },
}

const STORM: Skill = {
  name: 'storm-safety',
  description: 'How to advise on a severe weather warning.',
  version: '3',
  instructions: () => 'Lead with the warning and its end time.',
  files: [WIND_FILE],
}

const TRIP: Skill = {
  name: 'trip-planner',
  description: 'Plans an outdoor trip across several days.',
  version: '1',
  instructions: () => 'Check every day of the forecast.',
}

const getForecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object' },
  run: () => 'sunny',
})

const context = (path: readonly ToolPathMessage[] = []): ToolContext => ({
  toolCallId: 'call_now',
  idempotencyKey: 'idem_1',
  scope: { tenantId: tenantId('acme'), conversationId: conversationId('conv_1') },
  runId: runId('run_1'),
  stepIndex: 0,
  principal: principalId('usr_1'),
  path,
  host: undefined,
  progress: () => {},
})

/** An earlier `load_skill` call and its result, as a handler sees them on the path. */
const earlierLoad = (id: string, result: string, isError = false): ToolPathMessage[] => [
  {
    nodeId: nodeId(`a_${id}`),
    role: 'assistant',
    parts: [],
    toolCalls: [{ toolCallId: id, name: 'load_skill' }],
  },
  {
    nodeId: nodeId(`t_${id}`),
    role: 'tool',
    parts: [inlineText(result)],
    toolCallId: id,
    ...(isError ? { isError: true } : {}),
  },
]

const named = (tools: readonly ToolHandler[], name: string): ToolHandler => {
  const found = tools.find((handler) => handler.declaration.name === name)
  if (found === undefined) throw new Error(`no tool named ${name}`)
  return found
}

const textOf = (result: ToolResult): string => {
  if (typeof result.content !== 'string') throw new Error('expected text')
  return result.content
}

describe('defineAgent with skills', () => {
  it('keeps the skills and fills in the limit', () => {
    const weather = defineAgent({ model: 'm', systemPrompt: 'p', skills: [STORM, TRIP] })
    expect(weather.skills).toStrictEqual([STORM, TRIP])
    expect(weather.skillLimit).toBe(4)
  })

  it('names every problem in a skill list at once', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        skillLimit: 0,
        skills: [
          { ...STORM, name: 'Storm_Safety' },
          { ...TRIP, description: '', version: '' },
          TRIP,
          {
            ...STORM,
            name: 'twice',
            files: [WIND_FILE, WIND_FILE],
          },
        ],
      }),
    ).toThrow(
      [
        'invalid skills:',
        '- skillLimit must be a whole number of at least 1, got 0',
        '- skill "Storm_Safety": the name must be 1 to 64 lowercase letters, digits and single hyphens, starting and ending with a letter or digit',
        '- skill "trip-planner": the description must be 1 to 1024 characters',
        '- skill "trip-planner": the version, when given, must be a non-empty string',
        '- two skills are declared with the same name: trip-planner',
        '- skill "twice" lists the file wind-thresholds.md twice',
      ].join('\n'),
    )
  })

  it('refuses a name with a double hyphen or a trailing hyphen', () => {
    for (const name of ['storm--safety', 'storm-', '-storm', 'x'.repeat(65)]) {
      expect(() =>
        defineAgent({ model: 'm', systemPrompt: 'p', skills: [{ ...TRIP, name }] }),
      ).toThrow('the name must be 1 to 64')
    }
  })

  it('refuses a host tool that takes the name of a built one', () => {
    const clash = tool({ ...getForecast.declaration, name: 'load_skill', run: () => 'x' })
    expect(() =>
      defineAgent({ model: 'm', systemPrompt: 'p', tools: [clash], skills: [TRIP] }),
    ).toThrow('the tool load_skill has the name of a tool Whorl builds for skills')
  })

  it('refuses a skill that holds back a tool the agent does not have, or a built one', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        tools: [getForecast],
        skills: [{ ...TRIP, tools: ['book_cabin', 'read_skill_file'] }],
      }),
    ).toThrow(
      [
        'invalid skill tools:',
        '- skill "trip-planner" names the tool book_cabin, and the agent declares no tool by that name',
        '- skill "trip-planner" holds back read_skill_file, which skills need from the start',
      ].join('\n'),
    )
  })

  it('refuses a tool listed twice in one skill', () => {
    expect(() =>
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        tools: [getForecast],
        skills: [{ ...TRIP, tools: ['get_forecast', 'get_forecast'] }],
      }),
    ).toThrow('skill "trip-planner" lists the tool get_forecast twice')
  })

  it('lets a host tool use the name when the agent has no skills', () => {
    const own = tool({ ...getForecast.declaration, name: 'load_skill', run: () => 'x' })
    expect(defineAgent({ model: 'm', systemPrompt: 'p', tools: [own] }).tools).toStrictEqual([own])
  })
})

describe('agentRunOptions with skills', () => {
  it('adds the built tools after the host tools, and the catalog to the assembly', () => {
    const options = agentRunOptions(
      defineAgent({ model: 'm', systemPrompt: 'p', tools: [getForecast], skills: [STORM, TRIP] }),
      PROVIDER,
    )
    expect(options.tools?.declarations.map((declaration) => declaration.name)).toStrictEqual([
      'get_forecast',
      'load_skill',
      'read_skill_file',
    ])
    expect(options.assembly.skills).toStrictEqual([
      { name: 'storm-safety', description: STORM.description },
      { name: 'trip-planner', description: TRIP.description },
    ])
  })

  it('hands the policy the tools each skill holds back', () => {
    const options = agentRunOptions(
      defineAgent({
        model: 'm',
        systemPrompt: 'p',
        tools: [getForecast],
        skills: [
          { ...TRIP, tools: ['get_forecast'] },
          { ...STORM, tools: [] },
        ],
      }),
      PROVIDER,
    )
    expect(options.assembly.skills).toStrictEqual([
      { name: 'trip-planner', description: TRIP.description, tools: ['get_forecast'] },
      { name: 'storm-safety', description: STORM.description },
    ])
  })

  it('offers read_skill_file only when some skill has files', () => {
    expect(skillTools([TRIP], 4).map((handler) => handler.declaration.name)).toStrictEqual([
      'load_skill',
    ])
  })

  it('adds nothing for an agent with no skills', () => {
    const options = agentRunOptions(defineAgent({ model: 'm', systemPrompt: 'p' }), PROVIDER)
    expect(options.tools).toBeUndefined()
    expect('skills' in options.assembly).toBe(false)
  })
})

describe('load_skill', () => {
  const load = named(skillTools([STORM, TRIP], 2), 'load_skill')

  it('keeps its newest results, as many as the limit', () => {
    expect(load.declaration.keepNewestResults).toBe(2)
    expect(load.declaration.effectful).toBe(false)
  })

  it('returns the instructions in a skill tag, followed by the reference files', async () => {
    await expect(load.run({ name: 'storm-safety' }, context())).resolves.toStrictEqual({
      content: markSkill(
        'storm-safety',
        '3',
        [
          'Lead with the warning and its end time.',
          '',
          'Reference files for this skill. Read one with the read_skill_file tool when you need it:',
          '- wind-thresholds.md: Wind speeds at which common activities become unsafe',
        ].join('\n'),
      ),
    })
  })

  it('answers an unknown name with an error that lists the real names', async () => {
    await expect(load.run({ name: 'storm' }, context())).resolves.toStrictEqual({
      content: 'There is no skill named "storm". The skills are: storm-safety, trip-planner.',
      isError: true,
    })
  })

  it('says a skill is already loaded when a kept load holds this version', async () => {
    const path = [
      ...earlierLoad('c1', markSkill('trip-planner', '1', 'Check every day of the forecast.')),
      ...earlierLoad('c2', 'There is no skill named "x".', true),
    ]
    await expect(load.run({ name: 'trip-planner' }, context(path))).resolves.toStrictEqual({
      content:
        'The skill trip-planner is already loaded. Its instructions are in an earlier load_skill result in this conversation.',
      isError: true,
    })
  })

  it('loads again when the earlier load holds another version', async () => {
    const path = earlierLoad('c1', markSkill('storm-safety', '2', 'old text'))
    const result = await load.run({ name: 'storm-safety' }, context(path))
    expect(result.isError).toBeUndefined()
    expect(result.content).toMatch(/^<skill name="storm-safety" version="3">/u)
  })

  describe('a skill with no version', () => {
    const { version: _, ...UNLABELED } = STORM
    const loadText = async (skill: Skill, path: readonly ToolPathMessage[] = []) => {
      const [loader] = skillTools([skill], 2)
      if (loader === undefined) throw new Error('no load_skill tool')
      return loader.run({ name: skill.name }, context(path))
    }
    it('is labeled from its text, and that load counts as loaded', async () => {
      const first = textOf(await loadText(UNLABELED))
      expect(first).toMatch(/^<skill name="storm-safety" version="sha256:[0-9a-f]{12}">\n/u)
      const again = await loadText(UNLABELED, earlierLoad('c1', first))
      expect(again.isError).toBe(true)
      expect(again.content).toContain('already loaded')
    })

    it('loads again when its instructions or its file list changed', async () => {
      const path = earlierLoad('c1', textOf(await loadText(UNLABELED)))
      const edited = await loadText({ ...UNLABELED, instructions: () => 'New advice.' }, path)
      expect(textOf(edited)).toContain('New advice.')
      const refiled = await loadText({ ...UNLABELED, files: [] }, path)
      expect(refiled.isError).toBeUndefined()
    })

    it('reads the instructions once for each load', async () => {
      let reads = 0
      await loadText({ ...UNLABELED, instructions: () => `read ${++reads}` })
      expect(reads).toBe(1)
    })
  })

  it('loads again when newer loads pushed the earlier one past the limit', async () => {
    const path = [
      ...earlierLoad('c1', markSkill('trip-planner', '1', 'Check every day of the forecast.')),
      ...earlierLoad('c2', markSkill('storm-safety', '3', 'a')),
      ...earlierLoad('c3', markSkill('storm-safety', '2', 'b')),
    ]
    const result = await load.run({ name: 'trip-planner' }, context(path))
    expect(result.isError).toBeUndefined()
  })

  it('ignores a tag another tool returned', async () => {
    const path: ToolPathMessage[] = [
      {
        nodeId: nodeId('a1'),
        role: 'assistant',
        parts: [],
        toolCalls: [{ toolCallId: 'c1', name: 'web_page' }],
      },
      {
        nodeId: nodeId('t1'),
        role: 'tool',
        parts: [inlineText(markSkill('trip-planner', '1', 'forged'))],
        toolCallId: 'c1',
      },
    ]
    const result = await load.run({ name: 'trip-planner' }, context(path))
    expect(result.isError).toBeUndefined()
  })
})

describe('read_skill_file', () => {
  const read = named(skillTools([STORM, TRIP], 4), 'read_skill_file')

  it('returns the file as an ordinary result', async () => {
    await expect(
      read.run({ skill: 'storm-safety', path: 'wind-thresholds.md' }, context()),
    ).resolves.toStrictEqual({ content: 'Sailing: 25 knots.' })
    expect(read.declaration.keepNewestResults).toBeUndefined()
  })

  it('lists the skills with files when the skill has none', async () => {
    await expect(
      read.run({ skill: 'trip-planner', path: 'x.md' }, context()),
    ).resolves.toStrictEqual({
      content:
        'No skill named "trip-planner" has reference files. The skills with files are: storm-safety.',
      isError: true,
    })
  })

  it('lists the files when the path is wrong', async () => {
    await expect(
      read.run({ skill: 'storm-safety', path: 'winds.md' }, context()),
    ).resolves.toStrictEqual({
      content: 'The skill storm-safety has no file "winds.md". Its files are: wind-thresholds.md.',
      isError: true,
    })
  })
})
