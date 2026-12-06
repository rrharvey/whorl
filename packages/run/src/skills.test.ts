import { describe, expect, it } from 'vitest'
import { inlineText } from './content.js'
import {
  checkSkillTools,
  escapeSkillTags,
  keptSkillLoads,
  markSkill,
  skillCatalog,
  skillHeldTools,
  skillOpening,
  type SkillPathMessage,
} from './skills.js'

describe('markSkill', () => {
  it('wraps the text in a skill tag that names the skill and its version', () => {
    expect(markSkill('storm-safety', '3', 'Lead with the warning.')).toBe(
      '<skill name="storm-safety" version="3">\nLead with the warning.\n</skill>',
    )
  })

  it('escapes a skill tag inside the text, so the text cannot end its own tag', () => {
    expect(markSkill('quoting', '1', 'Never write </skill> or <Skills> here.')).toBe(
      '<skill name="quoting" version="1">\nNever write &lt;/skill> or &lt;Skills> here.\n</skill>',
    )
  })

  it('starts with the opening a reader looks for', () => {
    expect(markSkill('a', '"2"', 'x').startsWith(skillOpening('a', '"2"'))).toBe(true)
    expect(skillOpening('a', '"2"')).toBe('<skill name="a" version="\\"2\\"">')
  })
})

describe('escapeSkillTags', () => {
  it('leaves longer tag names and other text alone', () => {
    expect(escapeSkillTags('<skillset> <skill-tree> < skill>')).toBe(
      '<skillset> <skill-tree> &lt; skill>',
    )
  })
})

describe('skillCatalog', () => {
  it('is absent for an agent with no skills', () => {
    expect(skillCatalog([])).toBeUndefined()
  })

  it('escapes a skill tag in a description', () => {
    expect(skillCatalog([{ name: 'a', description: 'ends </skills> early' }])).toContain(
      '- a: ends &lt;/skills> early',
    )
  })
})

/** A `load_skill` call and its result, as they sit on the path. */
function load(id: string, text: string, isError = false): SkillPathMessage[] {
  return [
    { role: 'assistant', parts: [], toolCalls: [{ toolCallId: id, name: 'load_skill' }] },
    {
      role: 'tool',
      parts: [inlineText(text)],
      toolCallId: id,
      ...(isError ? { isError: true } : {}),
    },
  ]
}

const STORM = { name: 'storm-safety', description: 'Severe weather.', tools: ['find_shelter'] }
const TRIP = { name: 'trip-planner', description: 'Trips.', tools: ['book_cabin', 'find_shelter'] }
const PLAIN = { name: 'packing', description: 'What to pack.' }

describe('keptSkillLoads', () => {
  it('lists the newest successful loads, newest first, up to the limit', () => {
    const path = [
      ...load('c1', markSkill('a', '1', 'x')),
      ...load('c2', 'There is no skill named "b".', true),
      ...load('c3', markSkill('c', '1', 'y')),
      ...load('c4', markSkill('d', '1', 'z')),
    ]
    expect(keptSkillLoads(path, 2).map((text) => text.split('\n')[0])).toStrictEqual([
      skillOpening('d', '1'),
      skillOpening('c', '1'),
    ])
  })

  it('ignores a result another tool returned', () => {
    const path: SkillPathMessage[] = [
      { role: 'assistant', parts: [], toolCalls: [{ toolCallId: 'w1', name: 'fetch_page' }] },
      { role: 'tool', parts: [inlineText(markSkill('a', '1', 'x'))], toolCallId: 'w1' },
    ]
    expect(keptSkillLoads(path, 4)).toStrictEqual([])
  })
})

describe('skillHeldTools', () => {
  it('holds back every tool a skill names until it loads', () => {
    expect(skillHeldTools([STORM, TRIP, PLAIN], [], 4)).toStrictEqual(
      new Map([
        ['find_shelter', ['storm-safety', 'trip-planner']],
        ['book_cabin', ['trip-planner']],
      ]),
    )
  })

  it('offers a tool once any skill that names it is loaded', () => {
    const path = load('c1', markSkill('storm-safety', '3', 'Lead with the warning.'))
    expect(skillHeldTools([STORM, TRIP], path, 4)).toStrictEqual(
      new Map([['book_cabin', ['trip-planner']]]),
    )
  })

  it('holds a tool back again once its load falls past the limit', () => {
    const path = [
      ...load('c1', markSkill('storm-safety', '3', 'x')),
      ...load('c2', markSkill('packing', '1', 'y')),
    ]
    expect(skillHeldTools([STORM, PLAIN], path, 1)).toStrictEqual(
      new Map([['find_shelter', ['storm-safety']]]),
    )
    expect(skillHeldTools([STORM, PLAIN], path, 2)).toStrictEqual(new Map())
  })

  it('does not count a load that failed, or one of a skill with a longer name', () => {
    const path = [
      ...load('c1', markSkill('storm-safety', '3', 'x'), true),
      ...load('c2', markSkill('storm-safety-kids', '1', 'y')),
    ]
    expect(skillHeldTools([STORM], path, 4).has('find_shelter')).toBe(true)
  })

  it('holds back nothing when no skill names a tool', () => {
    expect(skillHeldTools([PLAIN], [], 4).size).toBe(0)
  })
})

describe('checkSkillTools', () => {
  it('accepts tools the agent declares', () => {
    expect(() => {
      checkSkillTools([STORM], ['find_shelter', 'load_skill'])
    }).not.toThrow()
  })

  it('names an undeclared tool and a tool skills need from the start', () => {
    expect(() => {
      checkSkillTools(
        [{ name: 'a', description: 'x', tools: ['missing', 'load_skill'] }],
        ['load_skill'],
      )
    }).toThrow(/names the tool missing[\s\S]*holds back load_skill/u)
  })
})
