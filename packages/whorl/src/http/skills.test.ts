/** The routes that list the skills a person may call, and that call one with a message. */

import { agentRunOptions, defineAgent, type Skill } from '../agent/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import { createConversationClient } from '../browser/index.js'
import { MemoryDriver } from '../memory/index.js'
import { scriptedModel } from '../run/testing.js'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpHost, type HttpHost, type MultiAgentHostOptions } from './host.js'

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
const PACK: Skill = {
  name: 'packing-list',
  description: 'Writes a packing list.',
  calledBy: 'person',
  instructions: () => 'Ask how many days.',
}

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    // One at a time, because the host closes its writers before the driver goes.
    // oxlint-disable-next-line eslint/no-await-in-loop
    await cleanup()
  }
})

function setup(over: Partial<MultiAgentHostOptions> = {}) {
  const model = scriptedModel([{ text: 'one' }, { text: 'two' }, { text: 'three' }])
  const agent = (skills: readonly Skill[]) =>
    agentRunOptions(defineAgent({ model: 'm', systemPrompt: 'Help.', skills }), model)
  const driver = new MemoryDriver()
  const host = createHttpHost({
    driver,
    identity: () => ({ tenantId: 't1', principal: 'usr_1' }),
    secretHashKey: { id: 'k1', key: new Uint8Array(32).fill(7) },
    agents: { shop: agent([REFUND, TONE]), travel: agent([PACK]) },
    defaultAgent: 'shop',
    ...over,
  })
  cleanups.push(
    () => driver.close(),
    () => host.close(),
  )
  return { host, model }
}

async function call(
  host: HttpHost,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const response = await host.fetch(
    new Request(`http://host.test/conversations/${path}`, {
      headers: {
        'content-type': 'application/json',
        [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    }),
  )
  return { status: response.status, body: await response.json() }
}

const first = (over: Record<string, unknown>) => ({ text: 'hi', expectedHeadNodeId: null, ...over })
const REFUND_ROW = { name: 'refund-help', description: 'Explains a refund.' }
const PACK_ROW = { name: 'packing-list', description: 'Writes a packing list.' }

describe('GET /conversations/:id/skills', () => {
  it('lists what a person may call, before and after the first message', async () => {
    const { host } = setup()
    const listed = { status: 200, body: { skills: [REFUND_ROW] } }
    expect(await call(host, 'c1/skills')).toStrictEqual(listed)
    expect((await call(host, 'c1/messages', first({}))).status).toBe(202)
    expect(await call(host, 'c1/skills')).toStrictEqual(listed)
  })

  it("answers for a new conversation's named agent, and then for the one it is bound to", async () => {
    const { host } = setup()
    expect((await call(host, 'c1/skills?agent=travel')).body).toStrictEqual({ skills: [PACK_ROW] })
    await call(host, 'c1/messages', first({ agent: 'travel' }))
    expect((await call(host, 'c1/skills')).body).toStrictEqual({ skills: [PACK_ROW] })
    expect(await call(host, 'c1/skills?agent=shop')).toStrictEqual({
      status: 409,
      body: { error: 'other-agent', agent: 'travel' },
    })
    expect((await call(host, 'c1/skills?agent=nobody')).status).toBe(400)
  })

  it("asks the host's own choice of agent for a new conversation", async () => {
    const { host } = setup({ agentForNewConversation: () => 'travel' })
    expect((await call(host, 'c1/skills')).body).toStrictEqual({ skills: [PACK_ROW] })
  })

  it('checks that the caller may read the conversation', async () => {
    const { host } = setup({ canAccess: ({ action }) => action !== 'read' })
    expect((await call(host, 'c1/skills')).status).toBe(403)
  })
})

describe('a message that calls a skill', () => {
  it('gives the model its instructions, and needs no text', async () => {
    const { host, model } = setup()
    const sent = await call(host, 'c1/messages', first({ text: '', skill: 'refund-help' }))
    expect(sent.status).toBe(202)
    await vi.waitFor(() => expect(model.requests).toHaveLength(1))
    expect(JSON.stringify(model.requests[0])).toContain('Give the date it arrives.')
  })

  it('never reads a call out of the text', async () => {
    const { host, model } = setup()
    await call(host, 'c1/messages', first({ text: '/refund-help order 12' }))
    await vi.waitFor(() => expect(model.requests).toHaveLength(1))
    const read = JSON.stringify(model.requests[0])
    expect(read).toContain('/refund-help order 12')
    expect(read).not.toContain('Give the date it arrives.')
  })

  it.each(['house-tone', 'no-such-skill'])('refuses %s, and writes nothing', async (name) => {
    const { host } = setup()
    expect(await call(host, 'c1/messages', first({ skill: name }))).toStrictEqual({
      status: 400,
      body: { error: 'unknown-skill', skill: name },
    })
    // The conversation is still empty, so a first message still goes in.
    expect((await call(host, 'c1/messages', first({}))).status).toBe(202)
  })

  it.each([[['refund-help']], [1], ['']])('refuses a skill field of %j', async (skill) => {
    const { host } = setup()
    expect((await call(host, 'c1/messages', first({ skill }))).status).toBe(400)
  })

  it('takes a skill on a new branch, and says so before an unknown one', async () => {
    const { host } = setup({ agentForNewConversation: () => 'shop' })
    const sent = (await call(host, 'c1/messages', first({}))).body
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a 202 body
    const { head } = sent as { head: string }
    let expected = head
    const branch = (skill: string) =>
      call(host, 'c1/branches', {
        text: 'again',
        expectedHeadNodeId: expected,
        fromNodeId: head,
        reason: 'edit',
        skill,
      })
    // The run moves the head, so ask until the branch lands on it.
    await vi.waitFor(async () => {
      const answer = await branch('refund-help')
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a refusal or a success, both with string ids
      const body = answer.body as { actualHead?: string; head?: string }
      expected = body.actualHead ?? body.head ?? expected
      expect(answer.status).toBe(200)
    })
    expect((await branch('house-tone')).body).toStrictEqual({
      error: 'unknown-skill',
      skill: 'house-tone',
    })
  })
})

describe('the browser client', () => {
  it('lists the skills, calls one, and sees its name and never its text', async () => {
    const { host } = setup()
    const server = createServer(host.requestListener)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise((resolve) => server.close(resolve)))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no port')
    const client = createConversationClient({
      baseUrl: `http://127.0.0.1:${address.port}`,
      conversationId: 'c1',
    })
    expect(await client.listSkills()).toStrictEqual([REFUND_ROW])
    await client.sendMessage('where is it?', { skill: 'refund-help' })
    await vi.waitFor(() => expect(client.getState().messages).toHaveLength(2))
    const state = client.getState()
    expect(state.messages[0]?.skill).toStrictEqual({ name: 'refund-help' })
    expect(JSON.stringify([...state.tree.nodes.values()])).not.toContain('Give the date')
    await expect(client.sendMessage('hi', { skill: 'house-tone' })).rejects.toMatchObject({
      status: 400,
      body: { error: 'unknown-skill' },
    })
    client.close()
    server.closeAllConnections()
  })
})
