import { describe, expect, it } from 'vitest'
import { parseSkillCall } from './skill-call.js'

const SKILLS = [{ name: 'fix-issue' }, { name: 'plan' }]

describe('parseSkillCall', () => {
  it('splits a typed command into the skill and its arguments', () => {
    expect(parseSkillCall('/fix-issue 123', SKILLS)).toStrictEqual({
      skill: 'fix-issue',
      text: '123',
    })
    expect(parseSkillCall('/plan   a week\nin Oslo  ', SKILLS)).toStrictEqual({
      skill: 'plan',
      text: 'a week\nin Oslo',
    })
  })

  it('takes a name with nothing after it', () => {
    expect(parseSkillCall('/plan', SKILLS)).toStrictEqual({ skill: 'plan', text: '' })
  })

  it.each([
    ['/etc/hosts is empty, why?'],
    ['/planner a week'],
    ['please /plan a week'],
    [' /plan a week'],
    ['/'],
    ['plan'],
  ])('leaves %j as an ordinary message', (text) => {
    expect(parseSkillCall(text, SKILLS)).toBeUndefined()
  })

  it('calls nothing when no skills are listed', () => {
    expect(parseSkillCall('/plan a week', [])).toBeUndefined()
  })
})
