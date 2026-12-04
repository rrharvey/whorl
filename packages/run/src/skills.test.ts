import { describe, expect, it } from 'vitest'
import { escapeSkillTags, markSkill, skillCatalog, skillOpening } from './skills.js'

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
