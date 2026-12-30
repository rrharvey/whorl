/**
 * Skills a person calls with a message: who may call which, what the model
 * reads for one, and what the model is never told.
 */

import { currentPath } from '../conversation/index.js'
import { UnknownSkillError } from '../run/index.js'
import { scriptedModel } from '../run/testing.js'
import { describe, expect, it } from 'vitest'
import { startConversation } from './conversation.js'
import { agentRunOptions, defineAgent } from './definition.js'
import type { Skill } from './skills.js'
import { tool } from './tool.js'

const CLOSE: Skill = {
  name: 'close-account',
  description: 'Closes the account, step by step.',
  calledBy: 'person',
  instructions: () => 'Confirm the name on the account first.',
  files: [{ path: 'fees.md', description: 'Closing fees', load: () => 'No fee.' }],
  tools: ['close_account'],
}
const REFUND: Skill = {
  name: 'refund-help',
  description: 'Explains a refund.',
  calledBy: 'both',
  instructions: () => 'Give the date it arrives.',
}
const TONE: Skill = {
  name: 'house-tone',
  description: 'How we write.',
  instructions: () => 'Be brief.',
}

const closeAccount = tool({
  name: 'close_account',
  description: 'Closes the account.',
  inputSchema: { type: 'object' },
  run: () => 'closed',
})

const agent = (skills: readonly Skill[], skillLimit = 4) =>
  defineAgent({
    model: 'scripted-1',
    systemPrompt: 'Help with bank accounts.',
    tools: [closeAccount],
    skills,
    skillLimit,
  })

const texts = (request: { messages: readonly { text: string }[] } | undefined): string =>
  (request?.messages ?? []).map((message) => message.text).join('\n')

describe('a skill a person calls', () => {
  it('reaches the model with the message, on its first call', async () => {
    const model = scriptedModel([{ text: 'Whose name is on it?' }])
    const chat = await startConversation(agent([CLOSE, REFUND, TONE]), model)
    const reply = await chat.send('Please close it.', { skill: 'close-account' })
    await chat.close()
    expect(reply.result).toMatchObject({ status: 'completed', stepCount: 1 })
    const read = texts(model.requests[0])
    expect(read).toContain('The user called the skill close-account. Follow its instructions.')
    expect(read).toContain('Confirm the name on the account first.')
    expect(read).toContain('- fees.md: Closing fees')
    // The words that came with the call follow the skill, labeled as its arguments.
    expect(read.indexOf('</skill>')).toBeLessThan(read.indexOf('ARGUMENTS: Please close it.'))
  })

  it('may be the whole message', async () => {
    const model = scriptedModel([{ text: 'Whose name is on it?' }])
    const chat = await startConversation(agent([CLOSE]), model)
    const reply = await chat.send('', { skill: 'close-account' })
    await chat.close()
    expect(reply.result.status).toBe('completed')
    expect(texts(model.requests[0])).not.toContain('ARGUMENTS')
  })

  it('is not repeated while an earlier call of it is still in view', async () => {
    const model = scriptedModel([{ text: 'one' }, { text: 'two' }])
    const chat = await startConversation(agent([REFUND]), model)
    await chat.send('Where is it?', { skill: 'refund-help' })
    await chat.send('And the other one?', { skill: 'refund-help' })
    await chat.close()
    const read = texts(model.requests[1])
    expect(read.split('Give the date it arrives.')).toHaveLength(2)
    expect(read).toContain('which are earlier in this conversation')
    expect(read).toContain('ARGUMENTS: And the other one?')
  })

  it('counts as loaded when the model asks for it as well', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'load_skill', arguments: { name: 'refund-help' } }] },
      (request) => ({ text: request.messages.at(-1)?.text ?? '' }),
    ])
    const chat = await startConversation(agent([REFUND]), model)
    const reply = await chat.send('Where is it?', { skill: 'refund-help' })
    await chat.close()
    expect(reply.text).toContain('already loaded')
  })

  it.each(['house-tone', 'no-such-skill'])('refuses %s with one answer', async (name) => {
    const model = scriptedModel([{ text: 'fine' }])
    const chat = await startConversation(agent([CLOSE, TONE]), model)
    const refused = chat.send('refused words', { skill: name })
    await expect(refused).rejects.toThrow(UnknownSkillError)
    await expect(refused).rejects.toThrow(
      `there is no skill named "${name}" that a person can call`,
    )
    // Nothing was written, so the next message is the first.
    await chat.send('hi')
    await chat.close()
    expect(texts(model.requests[0])).not.toContain('refused words')
  })

  it('is refused by an agent with no skill a person can call', async () => {
    const chat = await startConversation(agent([TONE]), scriptedModel([]))
    await expect(chat.send('hi', { skill: 'house-tone' })).rejects.toThrow(UnknownSkillError)
    await chat.close()
  })
})

describe('callableSkills', () => {
  const callable = (skills: readonly Skill[], limit?: number) =>
    agentRunOptions(agent(skills, limit), scriptedModel([])).callableSkills

  it('lists only what a person may call, by name and description', () => {
    expect(callable([CLOSE, REFUND, TONE])?.list).toStrictEqual([
      { name: 'close-account', description: 'Closes the account, step by step.' },
      { name: 'refund-help', description: 'Explains a refund.' },
    ])
    expect(callable([TONE])).toBeUndefined()
  })

  it('leaves out the text of a skill that is still in view', async () => {
    const skills = callable([CLOSE, REFUND], 1)
    const refund = await skills?.call('refund-help', [])
    if (refund === undefined) throw new Error('nothing was called')
    expect(refund.content).toBeDefined()
    const path = [{ role: 'user', parts: [], skill: refund }]
    expect((await skills?.call('refund-help', path))?.content).toBeUndefined()
    // A newer skill pushed it past the limit of one, so it is read again.
    const close = await skills?.call('close-account', path)
    if (close === undefined) throw new Error('nothing was called')
    const later = [...path, { role: 'user', parts: [], skill: close }]
    expect((await skills?.call('refund-help', later))?.content).toBeDefined()
  })

  it('lists the hint for what to type after the name', () => {
    const hinted: Skill = { ...REFUND, argumentHint: '[order number]' }
    expect(callable([hinted])?.list).toStrictEqual([
      { name: 'refund-help', description: 'Explains a refund.', argumentHint: '[order number]' },
    ])
    expect(() => agent([{ ...REFUND, argumentHint: ' ' }])).toThrow(
      'the argumentHint, when given, must be 1 to 200 characters',
    )
  })

  it("passes on the error of a skill's own instructions", async () => {
    const broken: Skill = {
      ...REFUND,
      instructions: () => Promise.reject(new Error('the file is gone')),
    }
    await expect(callable([broken])?.call('refund-help', [])).rejects.toThrow('the file is gone')
  })
})

describe('what the model learns of a skill only a person can call', () => {
  it('is nothing, until a person calls it', async () => {
    const model = scriptedModel([
      { calls: [{ name: 'load_skill', arguments: { name: 'close-account' } }] },
      {
        calls: [
          { name: 'read_skill_file', arguments: { skill: 'close-account', path: 'fees.md' } },
        ],
      },
      { text: 'ok' },
      {
        calls: [
          { name: 'read_skill_file', arguments: { skill: 'close-account', path: 'fees.md' } },
        ],
      },
      (request) => ({ text: request.messages.at(-1)?.text ?? '' }),
    ])
    const chat = await startConversation(agent([CLOSE, TONE]), model)
    await chat.send('hello')
    const [, , before] = model.requests
    expect(texts(model.requests[0])).not.toContain('close-account')
    expect(texts(before)).toContain(
      'There is no skill named "close-account". The skills are: house-tone.',
    )
    expect(texts(before)).toContain('No skill named "close-account" has reference files.')
    expect((await chat.send('close it', { skill: 'close-account' })).text).toContain('No fee.')
    await chat.close()
  })

  it('leaves out load_skill when the model may load none', () => {
    const { tools, assembly } = agentRunOptions(agent([CLOSE]), scriptedModel([]))
    expect(tools?.declarations.map((each) => each.name)).toStrictEqual([
      'close_account',
      'read_skill_file',
    ])
    // The limit still holds, with no tool to carry it.
    expect(assembly.skillLimit).toBe(4)
  })

  it('refuses a calledBy that is none of the three', () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a plain JavaScript config can hold this
    const wrong = { ...CLOSE, calledBy: 'user' } as unknown as Skill
    expect(() => agent([wrong])).toThrow('calledBy must be "model", "person" or "both"')
  })
})

describe('the saved message', () => {
  it('holds the exact text, tagged so no client sees it', async () => {
    const { MemoryDriver } = await import('../memory/index.js')
    const { openConversation } = await import('../conversation/index.js')
    const { conversationId, tenantId } = await import('../events/index.js')
    const driver = new MemoryDriver()
    const model = scriptedModel([{ text: 'ok' }])
    const chat = await startConversation(agent([CLOSE]), model, { driver, conversationId: 'c1' })
    await chat.send('close it', { skill: 'close-account' })
    await chat.close()
    const reopened = await openConversation(
      driver,
      { tenantId: tenantId('local'), conversationId: conversationId('c1') },
      { secretHashKey: { id: 'k', key: new Uint8Array(32) } },
    )
    const skill = currentPath(reopened.tree)[0]?.skill
    expect(skill?.content).toMatchObject({ kind: 'inline', tags: ['internal'] })
    expect(texts(model.requests[0])).toContain(
      skill?.content?.kind === 'inline' ? skill.content.data : 'no text',
    )
    await reopened.close()
    await driver.close()
  })
})
