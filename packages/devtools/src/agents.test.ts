/**
 * Several agents behind one dev tools server: which agent answers a message,
 * which one a conversation belongs to, and whose slots and tools rebuild a
 * recorded run. Every test talks to the server over HTTP, the way the screen does.
 */

import type { AddressInfo } from 'node:net'
import { openConversation } from '@rharvey/whorl/conversation'
import { conversationAgent } from '@rharvey/whorl/conversation/advanced'
import { conversationId, runId as toRunId } from '@rharvey/whorl/events'
import {
  inlineText,
  readStream,
  RUN_STARTED,
  type AgentRunConfig,
  type ProposalHook,
} from '@rharvey/whorl/run'
import { proposalHookRegistry, resolverRegistry } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { toolRegistry } from '@rharvey/whorl/tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentsIssues, servedAgents } from './agents.js'
import {
  APPROVE,
  jsonRenderer,
  MODEL_SETTINGS,
  PAY,
  PRINCIPAL,
  recordTurn,
  scriptedModel,
  SCOPE,
  SECRET_HASH_KEY,
  TENANT,
} from './fixtures.test-support.js'
import type { AgentsHostOptions, HostOptions } from './host.js'
import { createDevtoolsServer, type DevtoolsServer } from './server.js'

/** An agent that answers every message with its own words. */
function agent(says: string, over: Partial<AgentRunConfig> = {}): AgentRunConfig {
  return {
    renderer: jsonRenderer,
    adapter: scriptedModel([{ text: says }, { text: says }, { text: says }]),
    model: `${says}-model`,
    modelSettings: MODEL_SETTINGS,
    assembly: { budgetLimit: 100_000, systemPrompt: { text: `you are ${says}`, version: '1' } },
    ...over,
  }
}

const several = (
  agents: AgentsHostOptions['agents'],
  defaultAgent?: string,
): AgentsHostOptions => ({
  agents,
  ...(defaultAgent === undefined ? {} : { defaultAgent }),
  secretHashKey: SECRET_HASH_KEY,
})

const scopeOf = (id: string) => ({ tenantId: TENANT, conversationId: conversationId(id) })

describe('several agents in the dev tools', () => {
  let driver: SqliteDriver
  let open: DevtoolsServer[]
  let port: number

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
    open = []
  })

  afterEach(async () => {
    await Promise.all(open.map((server) => server.close()))
    await driver.close()
  })

  /** Starts a server with this host, stopping the one before it, as an edited config does. */
  async function serve(host?: HostOptions | AgentsHostOptions): Promise<void> {
    await Promise.all(open.splice(0).map((server) => server.close()))
    const server = createDevtoolsServer({ driver, ...(host === undefined ? {} : { host }) })
    open.push(server)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has an AddressInfo
    port = ((await server.listen(0)).address() as AddressInfo).port
  }

  // oxlint-disable-next-line typescript/no-explicit-any -- test-only: each test states what it expects of the body
  type Answer = { status: number; body: any }

  async function get(path: string): Promise<Answer> {
    const joined = `${path}${path.includes('?') ? '&' : '?'}tenant=${TENANT}`
    const response = await fetch(`http://127.0.0.1:${port}${joined}`)
    return { status: response.status, body: await response.json() }
  }

  async function post(path: string, body: unknown): Promise<Answer> {
    const joined = `${path}${path.includes('?') ? '&' : '?'}tenant=${TENANT}`
    const response = await fetch(`http://127.0.0.1:${port}${joined}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  const send = (id: string, head: string | null, extra: object = {}): Promise<Answer> =>
    post(`/conversations/${id}/messages`, {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: head,
      ...extra,
    })

  /** Waits for the run a send started, and answers with the head it left. */
  async function settled(id: string, run: string): Promise<string> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- asking again is the point
      const { body } = await get(`/conversations/${id}/runs`)
      const found = body.runs.find((each: { runId: string }) => each.runId === run)
      if (found !== undefined && found.outcome !== 'unfinished') {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one read, then done
        return (await get(`/conversations/${id}`)).body.head
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error(`run ${run} never ended`)
  }

  async function agentThatRan(id: string, run: string): Promise<unknown> {
    const events = await readStream(driver, { scope: 'run', ...scopeOf(id), runId: toRunId(run) })
    return events.find((event) => event.type === RUN_STARTED)?.payload
  }

  it('ties a conversation to the agent its first message names, and keeps it there', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))

    const first = await send('c1', null, { agent: 'weather' })
    expect(first.status).toBe(202)
    const head = await settled('c1', first.body.runId)
    expect(await conversationAgent(driver, scopeOf('c1'))).toBe('weather')
    expect((await get('/conversations/c1')).body).toMatchObject({ agent: 'weather' })

    // The second message names nobody and still goes to weather, not the default.
    const second = await send('c1', head)
    await settled('c1', second.body.runId)
    expect(await agentThatRan('c1', second.body.runId)).toMatchObject({ agent: 'weather' })
    expect(JSON.stringify((await get('/conversations/c1')).body.nodes)).not.toContain('notes')
  })

  it('gives a new conversation the default agent when the message names none', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }, 'weather'))
    const sent = await send('c1', null)
    await settled('c1', sent.body.runId)
    expect(await conversationAgent(driver, scopeOf('c1'))).toBe('weather')

    // Left out of the config, the default is the first agent.
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const other = await send('c2', null)
    await settled('c2', other.body.runId)
    expect(await conversationAgent(driver, scopeOf('c2'))).toBe('notes')
  })

  it('refuses a message to another agent before anything is saved', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const sent = await send('c1', null, { agent: 'notes' })
    const head = await settled('c1', sent.body.runId)
    const before = (await get('/conversations/c1')).body

    const refused = await send('c1', head, { agent: 'weather' })
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ reason: 'other-agent', agent: 'notes' })
    expect((await get('/conversations/c1')).body).toEqual(before)
  })

  it('answers 400 to a message naming an agent nobody configured, or a bad name', async () => {
    await serve(several({ notes: agent('notes') }))
    const unknown = await send('c1', null, { agent: 'nobody' })
    expect(unknown.status).toBe(400)
    expect(unknown.body.error).toContain('nobody')
    expect((await send('c1', null, { agent: 7 })).status).toBe(400)
    expect((await get('/conversations/c1')).body.nodes).toEqual([])
  })

  it('lets a conversation whose agent left the config be read and not written', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const sent = await send('c1', null, { agent: 'weather' })
    const head = await settled('c1', sent.body.runId)

    // One agent left, with no name, and one with another name: neither may answer.
    for (const host of [
      { ...agent('notes'), agent: 'notes', secretHashKey: SECRET_HASH_KEY },
      { ...agent('notes'), secretHashKey: SECRET_HASH_KEY },
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one server at a time
      await serve(host)
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      const refused = await send('c1', head)
      expect(refused.status).toBe(409)
      expect(refused.body.error).toContain('the agent weather, which is not in the config')
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      expect((await get('/conversations/c1')).body).toMatchObject({ head, agent: 'weather' })
    }
  })

  it('binds the conversations of a single named agent, and none of an unnamed one', async () => {
    await serve({ ...agent('notes'), agent: 'notes', secretHashKey: SECRET_HASH_KEY })
    await settled('named', (await send('named', null)).body.runId)
    expect(await conversationAgent(driver, scopeOf('named'))).toBe('notes')

    await serve({ ...agent('plain'), secretHashKey: SECRET_HASH_KEY })
    await settled('plain', (await send('plain', null)).body.runId)
    expect(await conversationAgent(driver, scopeOf('plain'))).toBeUndefined()

    // A name the log does not take worked before conversations were bound. It still does.
    await serve({ ...agent('odd'), agent: 'My notes', secretHashKey: SECRET_HASH_KEY })
    const odd = await send('odd', null)
    const again = await send('odd', await settled('odd', odd.body.runId))
    expect(again.status).toBe(202)
    expect(await conversationAgent(driver, scopeOf('odd'))).toBeUndefined()
  })

  describe('a conversation written before conversations were bound', () => {
    /** Writes a message and a run the way the dev tools once did: no binding, and maybe a name. */
    async function older(name: string | undefined): Promise<string> {
      await recordTurn(
        driver,
        scriptedModel([{ text: 'old' }]),
        'hello',
        name === undefined ? {} : { agent: name },
      )
      return (await get(`/conversations/${SCOPE.conversationId}`)).body.head
    }

    it.each([
      ['the agent its latest run names', 'weather', 'weather'],
      ['the default when its run names an agent that is gone', 'gone', 'notes'],
      ['the default when its run names none', undefined, 'notes'],
    ])('goes to %s', async (_, ran, expected) => {
      await serve(several({ notes: agent('notes'), weather: agent('weather') }))
      const head = await older(ran)

      const listed = await get('/conversations')
      expect(listed.body.conversations).toMatchObject([{ agent: expected }])
      const sent = await send(SCOPE.conversationId, head)
      expect(sent.status).toBe(202)
      await settled(SCOPE.conversationId, sent.body.runId)
      expect(await agentThatRan(SCOPE.conversationId, sent.body.runId)).toMatchObject({
        agent: expected,
      })
      // Only the first event may bind a conversation, so this one stays as it was.
      expect(await conversationAgent(driver, SCOPE)).toBeUndefined()
    })

    it('refuses a message that names some other agent', async () => {
      await serve(several({ notes: agent('notes'), weather: agent('weather') }))
      const head = await older('weather')
      expect((await send(SCOPE.conversationId, head, { agent: 'notes' })).status).toBe(409)
    })

    it('keeps answering when a single agent was renamed', async () => {
      await serve({ ...agent('new'), agent: 'new-name', secretHashKey: SECRET_HASH_KEY })
      const head = await older('old-name')
      expect((await send(SCOPE.conversationId, head)).status).toBe(202)
    })
  })

  it('lists each conversation with its agent, and filters to one', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    await settled('c1', (await send('c1', null, { agent: 'notes' })).body.runId)
    await settled('c2', (await send('c2', null, { agent: 'weather' })).body.runId)

    const all = await get('/conversations')
    expect(
      Object.fromEntries(
        all.body.conversations.map((row: { conversationId: string; agent: string }) => [
          row.conversationId,
          row.agent,
        ]),
      ),
    ).toEqual({ c1: 'notes', c2: 'weather' })

    // The filter narrows the rows and the count, and still names every agent to pick.
    const weather = await get('/conversations?agent=weather')
    expect(weather.body).toMatchObject({
      matched: 1,
      conversations: [{ conversationId: 'c2' }],
      agents: ['notes', 'weather'],
    })
  })

  it('says which agents it runs, and lists recorded ones with no host', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }, 'weather'))
    expect((await get('/capabilities')).body).toEqual({
      write: true,
      delete: true,
      agents: [
        { name: 'notes', model: 'notes-model' },
        { name: 'weather', model: 'weather-model' },
      ],
      defaultAgent: 'weather',
    })
    await settled('c1', (await send('c1', null, { agent: 'notes' })).body.runId)

    await serve()
    expect((await get('/capabilities')).body).toEqual({ write: false, delete: false, agents: [] })
    expect((await get('/conversations')).body.conversations).toMatchObject([{ agent: 'notes' }])
  })

  /** An agent that pins a note through a resolver called `notes`, whose text is this agent's own. */
  function pinning(says: string): AgentRunConfig {
    const pin: ProposalHook = {
      id: 'pin',
      version: '1',
      async run(ctx) {
        await ctx.propose({
          op: 'state.set',
          slot: 'pinned',
          scope: 'run',
          initiator: 'system',
          member: { kind: 'ref', ref: 'groceries', versionId: 'v1' },
        })
      },
    }
    return agent(says, {
      hooks: proposalHookRegistry([pin]),
      slots: {
        declarations: [
          {
            name: 'pinned',
            shape: 'register',
            member: 'ref',
            resolver: 'notes',
            scope: 'run',
            addBy: ['system'],
            removeBy: ['system'],
            onRemoved: 'silent',
          },
        ],
        resolvers: resolverRegistry([
          {
            id: 'notes',
            version: '1',
            resolve: () => Promise.resolve(inlineText(`${says} groceries`)),
          },
        ]),
      },
    })
  }

  it('rebuilds each request with the slots of the agent that ran it', async () => {
    const both = { cook: pinning('cook'), shop: pinning('shop') }
    await serve(several(both))
    const runs: Record<string, string> = {}
    for (const name of ['cook', 'shop']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one conversation at a time
      const sent = await send(name, null, { agent: name })
      runs[name] = sent.body.runId
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      await settled(name, sent.body.runId)
    }

    for (const name of ['cook', 'shop']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one run at a time
      const request = await get(`/runs/${runs[name]}/steps/0/request?conversation=${name}`)
      expect(request.body).toMatchObject({ status: 'match' })
      expect(JSON.stringify(request.body)).toContain(`${name} groceries`)
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      const slots = await get(`/runs/${runs[name]}/slots?conversation=${name}`)
      expect(slots.body.steps[0].slots[0].members[0].shown).toMatchObject({ status: 'match' })
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      const verified = await get(`/runs/${runs[name]}/verify?conversation=${name}`)
      expect(verified.body).toMatchObject({ status: 'clean' })
    }

    // With shop gone, its slots cannot be read. Cook's and bake's would show text
    // the model never saw, so the step says it cannot be rebuilt.
    await serve(several({ cook: both.cook, bake: pinning('bake') }))
    const gone = await get(`/runs/${runs['shop']}/steps/0/request?conversation=shop`)
    expect(gone.body).toMatchObject({ status: 'unavailable' })
    expect(JSON.stringify(gone.body)).not.toContain('cook groceries')
  })

  it('replays a run with its own agent, into a conversation of that agent', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const sent = await send('c1', null, { agent: 'weather' })
    await settled('c1', sent.body.runId)
    const body = {
      source: { tenantId: TENANT, conversationId: 'c1', runId: sent.body.runId },
      into: { conversationId: 'c1-again' },
      principal: PRINCIPAL,
    }

    const replayed = await post('/replay', body)
    expect(replayed.status).toBe(200)
    expect(await conversationAgent(driver, scopeOf('c1-again'))).toBe('weather')
    expect((await get('/conversations/c1-again')).body).toMatchObject({ agent: 'weather' })
    expect(await agentThatRan('c1-again', replayed.body.replay.runId)).toMatchObject({
      runKind: 'eval',
      agent: 'weather',
    })

    await serve(several({ notes: agent('notes'), other: agent('other') }))
    const refused = await post('/replay', { ...body, into: { conversationId: 'c1-more' } })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toContain('weather')
  })

  it.each([
    ['a client result', false],
    ['an approval', true],
  ])('carries a paused run on with its own agent after %s', async (_, approval) => {
    const approve = toolRegistry([
      { declaration: PAY, needsApproval: true, run: () => Promise.resolve({ content: 'paid' }) },
    ])
    const pausing = agent('weather', {
      adapter: scriptedModel([
        { text: '', toolCalls: [{ id: 'call_1', name: approval ? 'pay' : 'approve', args: {} }] },
        { text: 'weather went on' },
      ]),
      assembly: {
        budgetLimit: 100_000,
        systemPrompt: { text: 'you are weather', version: '1' },
        ...(approval ? {} : { tools: [APPROVE] }),
      },
      ...(approval ? { tools: approve } : {}),
    })
    await serve(several({ notes: agent('notes'), weather: pausing }))
    const sent = await send('c1', null, { agent: 'weather' })
    const at = `/runs/${sent.body.runId}`
    let call: { toolCallId: string } | null = null
    for (let attempt = 0; attempt < 200 && call === null; attempt += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- waits for the run to pause
      call = (await get(`${at}/suspended?conversation=c1`)).body.call
      // oxlint-disable-next-line eslint/no-await-in-loop -- see above
      if (call === null) await new Promise((resolve) => setTimeout(resolve, 5))
    }

    const resumed = await post(`${at}/resume?conversation=c1`, {
      principal: PRINCIPAL,
      toolCallId: 'call_1',
      ...(approval ? { decision: { approved: true } } : { result: { content: 'yes' } }),
    })
    expect(resumed.body).toMatchObject({ status: 'completed' })
    expect(JSON.stringify((await get('/conversations/c1')).body)).toContain('weather went on')
  })

  it('takes one of two first messages sent at once to different agents', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const both = await Promise.all([
      send('c1', null, { agent: 'notes' }),
      send('c1', null, { agent: 'weather' }),
    ])
    expect(
      both.map((each) => each.status).toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([202, 409])
    const won = both.find((each) => each.status === 202)
    await settled('c1', won?.body.runId)
    const bound = await conversationAgent(driver, scopeOf('c1'))
    expect(await agentThatRan('c1', won?.body.runId)).toMatchObject({ agent: bound })
  })

  it('stops at startup on a map it cannot serve', () => {
    expect(() => createDevtoolsServer({ driver, host: several({}) })).toThrow(TypeError)
  })

  it('leaves a conversation nobody spoke in without an agent', async () => {
    await serve(several({ notes: agent('notes'), weather: agent('weather') }))
    const writer = await openConversation(driver, scopeOf('c1'), {
      secretHashKey: SECRET_HASH_KEY,
      principal: PRINCIPAL,
    })
    await writer.close()
    expect((await get('/conversations/c1')).body.agent).toBeUndefined()
  })
})

describe('agentsIssues', () => {
  it('names every problem with a map', () => {
    expect(agentsIssues({}, undefined)).toEqual(['agents must hold at least one agent'])
    expect(agentsIssues({ 'my notes': {}, weather: { agent: 'rain' } }, 'gone')).toEqual([
      expect.stringContaining('"my notes"'),
      'agents.weather is named "rain"',
      'defaultAgent "gone" is not one of agents',
    ])
    expect(agentsIssues({ notes: { agent: 'notes' }, weather: {} }, 'weather')).toEqual([])
  })

  it('gives each agent its key as its name, and the shared secret key', () => {
    const served = servedAgents(several({ notes: agent('notes') }))
    expect(served.defaultAgent).toBe('notes')
    expect(served.byName.get('notes')).toMatchObject({
      agent: 'notes',
      secretHashKey: SECRET_HASH_KEY,
    })
  })
})
