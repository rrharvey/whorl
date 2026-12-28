import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import {
  CONVERSATION_AGENT_BOUND,
  MESSAGE_APPENDED,
  openConversation,
} from '../conversation/index.js'
import {
  conversationId,
  principalId,
  runId,
  tenantId,
  traceId,
  type DurableEvent,
} from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import {
  DEFAULT_POLICY,
  inlineText,
  readStream,
  RUN_STARTED,
  type ModelAdapter,
  type ProviderRequest,
  type Renderer,
} from '../run/index.js'
import { SqliteDriver } from '../sqlite/index.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createHttpHost,
  type HttpHost,
  type HttpHostAgent,
  type MultiAgentHostOptions,
} from './host.js'
import type { IdentityResolver } from './identity.js'

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const TENANT = tenantId('t1')
const identity: IdentityResolver = () => ({ tenantId: 't1', principal: 'usr_1' })

const renderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input): ProviderRequest {
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: 'fake/json@1',
      body: new TextEncoder().encode(JSON.stringify({ blocks: input.blocks.length })),
      modelSettings: input.modelSettings,
    }
  },
}

/** An adapter that always answers with the same text, so a reply says which agent wrote it. */
function answering(text: string): ModelAdapter {
  return {
    providerId: 'fake',
    send: () =>
      Promise.resolve({
        parts: [inlineText(text, ['model-output'])],
        deltaCount: 0,
        stopReason: 'end',
        usage: { normalized: { inputTokens: 1, outputTokens: 1 }, provider: {} },
      }),
  }
}

function agent(text: string): HttpHostAgent {
  return {
    renderer,
    adapter: answering(text),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
  }
}

const drivers: StorageDriver[] = []
const hosts: HttpHost[] = []

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()))
  await Promise.all(drivers.splice(0).map((made) => made.close()))
})

function driver(): StorageDriver {
  const made = new SqliteDriver({ path: ':memory:' })
  drivers.push(made)
  return made
}

function twoAgentHost(store: StorageDriver): HttpHost {
  const host = createHttpHost({
    driver: store,
    identity,
    secretHashKey: SECRET_HASH_KEY,
    agents: { weather: agent('sunny'), notes: agent('noted') },
    defaultAgent: 'weather',
  })
  hosts.push(host)
  return host
}

function send(host: HttpHost, convo: string, body: Record<string, unknown>): Promise<Response> {
  return host.fetch(
    new Request(`http://host.test/conversations/${convo}/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
      },
      body: JSON.stringify(body),
    }),
  )
}

async function events(store: StorageDriver, convo: string): Promise<readonly DurableEvent[]> {
  return readStream(store, {
    scope: 'conversation',
    tenantId: TENANT,
    conversationId: conversationId(convo),
  })
}

/** The texts of the conversation's messages, once `count` of them are on the log. */
async function settledTexts(store: StorageDriver, convo: string, count: number): Promise<string[]> {
  const deadline = Date.now() + 3000
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling until the run lands
    const texts = (await events(store, convo))
      .filter((event) => event.type === MESSAGE_APPENDED)
      .map((event) => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is the node
        const node = event.payload as { parts: { kind: string; data?: string }[] }
        return node.parts.map((part) => part.data ?? '').join('')
      })
    if (texts.length >= count) return texts
    if (Date.now() > deadline) throw new Error(`expected ${count} messages, saw ${texts.length}`)
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling until the run lands
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function runAgent(store: StorageDriver, convo: string, run: string): Promise<unknown> {
  const runEvents = await readStream(store, {
    scope: 'run',
    tenantId: TENANT,
    conversationId: conversationId(convo),
    runId: runId(run),
  })
  const started = runEvents.find((event) => event.type === RUN_STARTED)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the run.started payload
  return (started?.payload as { agent?: string } | undefined)?.agent
}

async function accepted(res: Response): Promise<string> {
  expect(res.status).toBe(202)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the 202 body
  return ((await res.json()) as { runId: string }).runId
}

describe('a host serving several agents', () => {
  it('binds a new conversation to the agent its first message names', async () => {
    const store = driver()
    const host = twoAgentHost(store)
    const run = await accepted(
      await send(host, 'conv_n', {
        text: 'remember milk',
        expectedHeadNodeId: null,
        agent: 'notes',
      }),
    )
    expect(await settledTexts(store, 'conv_n', 2)).toStrictEqual(['remember milk', 'noted'])
    expect((await events(store, 'conv_n'))[0]?.type).toBe(CONVERSATION_AGENT_BOUND)
    expect(await runAgent(store, 'conv_n', run)).toBe('notes')
  })

  it('runs the bound agent for a later message that names none', async () => {
    const store = driver()
    const host = twoAgentHost(store)
    await accepted(
      await send(host, 'conv_n', {
        text: 'remember milk',
        expectedHeadNodeId: null,
        agent: 'notes',
      }),
    )
    await settledTexts(store, 'conv_n', 2)
    const head = (await events(store, 'conv_n')).findLast(
      (event) => event.type === MESSAGE_APPENDED,
    )
    if (head === undefined) throw new Error('no reply on the log')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the last message is the reply
    const headNode = (head.payload as { nodeId: string }).nodeId
    const run = await accepted(
      await send(host, 'conv_n', { text: 'and eggs', expectedHeadNodeId: headNode }),
    )
    expect(await settledTexts(store, 'conv_n', 4)).toStrictEqual([
      'remember milk',
      'noted',
      'and eggs',
      'noted',
    ])
    expect(await runAgent(store, 'conv_n', run)).toBe('notes')
  })

  it('refuses a message for another agent and writes nothing', async () => {
    const store = driver()
    const host = twoAgentHost(store)
    await accepted(
      await send(host, 'conv_n', {
        text: 'remember milk',
        expectedHeadNodeId: null,
        agent: 'notes',
      }),
    )
    await settledTexts(store, 'conv_n', 2)
    const before = (await events(store, 'conv_n')).length
    const res = await send(host, 'conv_n', {
      text: 'rain tomorrow?',
      expectedHeadNodeId: null,
      agent: 'weather',
    })
    expect(res.status).toBe(409)
    expect(await res.json()).toStrictEqual({ error: 'other-agent', agent: 'notes' })
    expect(await events(store, 'conv_n')).toHaveLength(before)
  })

  it('binds a first message that names no agent to the default agent', async () => {
    const store = driver()
    const host = twoAgentHost(store)
    const run = await accepted(
      await send(host, 'conv_w', { text: 'rain tomorrow?', expectedHeadNodeId: null }),
    )
    expect(await settledTexts(store, 'conv_w', 2)).toStrictEqual(['rain tomorrow?', 'sunny'])
    expect((await events(store, 'conv_w'))[0]?.payload).toStrictEqual({ agent: 'weather' })
    expect(await runAgent(store, 'conv_w', run)).toBe('weather')
  })

  it('answers 400 for an agent it does not serve', async () => {
    const host = twoAgentHost(driver())
    const res = await send(host, 'conv_x', {
      text: 'hello',
      expectedHeadNodeId: null,
      agent: 'calendar',
    })
    expect(res.status).toBe(400)
  })

  it('serves an unbound conversation with messages as the default agent, and only that one', async () => {
    const store = driver()
    const writer = await openConversation(
      store,
      { tenantId: TENANT, conversationId: conversationId('conv_old') },
      { secretHashKey: SECRET_HASH_KEY },
    )
    const first = await writer.appendMessage({
      traceId: traceId('trace_1'),
      initiator: 'user',
      principal: principalId('usr_1'),
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('an old message', ['user-content'])],
    })
    await writer.close()
    if (!first.ok) throw new Error('setup failed')

    const host = twoAgentHost(store)
    const refused = await send(host, 'conv_old', {
      text: 'take a note',
      expectedHeadNodeId: first.head,
      agent: 'notes',
    })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toStrictEqual({ error: 'other-agent', agent: 'weather' })

    const run = await accepted(
      await send(host, 'conv_old', { text: 'rain tomorrow?', expectedHeadNodeId: first.head }),
    )
    expect(await settledTexts(store, 'conv_old', 3)).toStrictEqual([
      'an old message',
      'rain tomorrow?',
      'sunny',
    ])
    expect(await runAgent(store, 'conv_old', run)).toBe('weather')
    // Only seq 1 may hold a binding, so the old conversation stays unbound.
    expect((await events(store, 'conv_old')).map((event) => event.type)).not.toContain(
      CONVERSATION_AGENT_BOUND,
    )
  })

  it('refuses agent options it cannot serve, at startup', () => {
    const store = driver()
    const base = { driver: store, identity, secretHashKey: SECRET_HASH_KEY }
    expect(() =>
      createHttpHost({ ...base, agents: { weather: agent('sunny') }, defaultAgent: 'notes' }),
    ).toThrow(/defaultAgent "notes"/)
    expect(() =>
      createHttpHost({
        ...base,
        agents: { weather: { ...agent('sunny'), agent: 'notes' } },
        defaultAgent: 'weather',
      }),
    ).toThrow(/agents.weather is named "notes"/)
    expect(() =>
      createHttpHost({ ...base, agents: { 'two words': agent('x') }, defaultAgent: 'two words' }),
    ).toThrow(/agent name/)
  })
})

describe('a host that chooses the agent for a new conversation', () => {
  type Choose = NonNullable<MultiAgentHostOptions['agentForNewConversation']>

  function choosingHost(
    store: StorageDriver,
    agentForNewConversation: Choose,
    resolver: IdentityResolver = identity,
  ): HttpHost {
    const host = createHttpHost({
      driver: store,
      identity: resolver,
      secretHashKey: SECRET_HASH_KEY,
      agents: { weather: agent('sunny'), notes: agent('noted') },
      defaultAgent: 'weather',
      agentForNewConversation,
    })
    hosts.push(host)
    return host
  }

  async function lastHead(store: StorageDriver, convo: string): Promise<string> {
    const last = (await events(store, convo)).findLast((event) => event.type === MESSAGE_APPENDED)
    if (last === undefined) throw new Error('no message on the log')
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a message.appended payload is the node
    return (last.payload as { nodeId: string }).nodeId
  }

  it('asks with the identity the resolver returned, and binds the answer', async () => {
    const store = driver()
    const seen: unknown[] = []
    const who = { tenantId: 't1', principal: 'usr_1', hostContext: { plan: 'trial' } }
    const host = choosingHost(
      store,
      (asked) => {
        seen.push(asked)
        return Promise.resolve('notes')
      },
      () => who,
    )
    const run = await accepted(await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_c', 2)).toStrictEqual(['hi', 'noted'])
    expect((await events(store, 'conv_c'))[0]?.payload).toStrictEqual({ agent: 'notes' })
    expect(await runAgent(store, 'conv_c', run)).toBe('notes')
    expect(seen).toStrictEqual([who])
  })

  it('gives the conversation to the default agent when the answer is undefined', async () => {
    const store = driver()
    const host = choosingHost(store, () => undefined)
    await accepted(await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_c', 2)).toStrictEqual(['hi', 'sunny'])
    expect((await events(store, 'conv_c'))[0]?.payload).toStrictEqual({ agent: 'weather' })
  })

  it('does not ask when the message names an agent', async () => {
    const store = driver()
    let asked = 0
    const host = choosingHost(store, () => {
      asked += 1
      return 'notes'
    })
    await accepted(
      await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null, agent: 'weather' }),
    )
    expect(await settledTexts(store, 'conv_c', 2)).toStrictEqual(['hi', 'sunny'])
    expect(asked).toBe(0)
  })

  it('keeps a started conversation with its agent when the answer changes', async () => {
    const store = driver()
    const answers = ['notes', 'weather']
    const host = choosingHost(store, () => answers.shift())
    await accepted(await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null }))
    await settledTexts(store, 'conv_c', 2)
    const expectedHeadNodeId = await lastHead(store, 'conv_c')
    await accepted(await send(host, 'conv_c', { text: 'more', expectedHeadNodeId }))
    expect(await settledTexts(store, 'conv_c', 4)).toStrictEqual(['hi', 'noted', 'more', 'noted'])
    expect(answers).toStrictEqual(['weather'])
  })

  it('serves a conversation with messages and no binding as the default agent', async () => {
    const store = driver()
    const writer = await openConversation(
      store,
      { tenantId: TENANT, conversationId: conversationId('conv_old') },
      { secretHashKey: SECRET_HASH_KEY },
    )
    const first = await writer.appendMessage({
      traceId: traceId('trace_1'),
      initiator: 'user',
      principal: principalId('usr_1'),
      expectedHeadNodeId: undefined,
      role: 'user',
      parts: [inlineText('an old message', ['user-content'])],
    })
    await writer.close()
    if (!first.ok) throw new Error('setup failed')
    const host = choosingHost(store, () => 'notes')
    await accepted(await send(host, 'conv_old', { text: 'hi', expectedHeadNodeId: first.head }))
    expect(await settledTexts(store, 'conv_old', 3)).toStrictEqual([
      'an old message',
      'hi',
      'sunny',
    ])
  })

  it.each([
    ['answers an agent it does not serve', () => 'calendar', /not one of agents/],
    [
      'throws',
      () => {
        throw new Error('plans are down')
      },
      /plans are down/,
    ],
  ] satisfies [string, Choose, RegExp][])(
    'answers 500 and saves nothing when the function %s',
    async (_, choose, message) => {
      const store = driver()
      const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const host = choosingHost(store, choose)
      const res = await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null })
      expect(res.status).toBe(500)
      expect(await res.text()).toMatch(message)
      expect(logged).toHaveBeenCalledOnce()
      logged.mockRestore()
      expect(await events(store, 'conv_c')).toStrictEqual([])
    },
  )

  it('refuses the later of two first messages as stale, whatever agent each was given', async () => {
    const store = driver()
    const answers = ['notes', 'weather']
    const host = choosingHost(store, () => Promise.resolve(answers.shift()))
    const body = { text: 'hi', expectedHeadNodeId: null }
    const both = await Promise.all([send(host, 'conv_c', body), send(host, 'conv_c', body)])
    expect(both.map((res) => res.status).toSorted((a, b) => a - b)).toStrictEqual([202, 409])
    const refused = both.find((res) => res.status === 409)
    expect(await refused?.json()).toMatchObject({ error: 'stale-head' })
    await settledTexts(store, 'conv_c', 2)
  })

  it('follows a binding another message wrote while the function was deciding', async () => {
    const store = driver()
    const asked = Promise.withResolvers<undefined>()
    const answer = Promise.withResolvers<string>()
    const host = choosingHost(store, () => {
      asked.resolve(undefined)
      return answer.promise
    })
    const body = { text: 'hi', expectedHeadNodeId: null }
    const waiting = send(host, 'conv_c', body)
    await asked.promise
    await accepted(await send(host, 'conv_c', { ...body, agent: 'notes' }))
    answer.resolve('weather')
    const res = await waiting
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'stale-head' })
    await settledTexts(store, 'conv_c', 2)
  })

  it('asks once for a message it has to try again after another process wrote', async () => {
    const store = driver()
    let asked = 0
    const host = choosingHost(store, async () => {
      asked += 1
      // A second process opens the same conversation, which takes it over.
      const other = await openConversation(
        store,
        { tenantId: TENANT, conversationId: conversationId('conv_c') },
        { secretHashKey: SECRET_HASH_KEY },
      )
      await other.close()
      return 'notes'
    })
    await accepted(await send(host, 'conv_c', { text: 'hi', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_c', 2)).toStrictEqual(['hi', 'noted'])
    expect(asked).toBe(1)
  })
})

describe('a host serving one agent', () => {
  it('refuses a conversation bound to another agent when its agent is unnamed', async () => {
    const store = driver()
    await accepted(
      await send(twoAgentHost(store), 'conv_n', {
        text: 'remember milk',
        expectedHeadNodeId: null,
        agent: 'notes',
      }),
    )
    await settledTexts(store, 'conv_n', 2)

    const unnamed = createHttpHost({
      driver: store,
      identity,
      secretHashKey: SECRET_HASH_KEY,
      ...agent('hello'),
    })
    hosts.push(unnamed)
    const res = await send(unnamed, 'conv_n', { text: 'hi', expectedHeadNodeId: null })
    expect(res.status).toBe(409)
    expect(await res.json()).toStrictEqual({ error: 'other-agent', agent: 'notes' })
  })

  it('binds nothing when its agent is unnamed', async () => {
    const store = driver()
    const unnamed = createHttpHost({
      driver: store,
      identity,
      secretHashKey: SECRET_HASH_KEY,
      ...agent('hello'),
    })
    hosts.push(unnamed)
    const run = await accepted(
      await send(unnamed, 'conv_u', { text: 'hi', expectedHeadNodeId: null }),
    )
    expect(await settledTexts(store, 'conv_u', 2)).toStrictEqual(['hi', 'hello'])
    expect((await events(store, 'conv_u'))[0]?.type).toBe(MESSAGE_APPENDED)
    expect(await runAgent(store, 'conv_u', run)).toBeUndefined()
  })

  it("runs the agent's guardrail on every turn", async () => {
    const store = driver()
    const guarded = createHttpHost({
      driver: store,
      identity,
      secretHashKey: SECRET_HASH_KEY,
      ...agent('see example.com'),
      guardrail: {
        id: 'no-links',
        version: '1',
        check: () => ({ verdict: 'replace', text: 'I can only talk about the weather.' }),
      },
    })
    hosts.push(guarded)
    await accepted(await send(guarded, 'conv_g', { text: 'hi', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_g', 2)).toStrictEqual([
      'hi',
      'I can only talk about the weather.',
    ])
  })

  it('binds each new conversation to its agent when it is named', async () => {
    const store = driver()
    const named = createHttpHost({
      driver: store,
      identity,
      secretHashKey: SECRET_HASH_KEY,
      ...agent('sunny'),
      agent: 'weather',
    })
    hosts.push(named)
    const run = await accepted(
      await send(named, 'conv_w', { text: 'hi', expectedHeadNodeId: null }),
    )
    await settledTexts(store, 'conv_w', 2)
    expect((await events(store, 'conv_w'))[0]?.payload).toStrictEqual({ agent: 'weather' })
    expect(await runAgent(store, 'conv_w', run)).toBe('weather')
  })
})

describe('an agent with its own assembly policy', () => {
  it('assembles every step with that policy', async () => {
    const store = driver()
    let decided = 0
    const host = createHttpHost({
      driver: store,
      identity,
      secretHashKey: SECRET_HASH_KEY,
      ...agent('counted'),
      policy: {
        ...DEFAULT_POLICY,
        id: 'test/counting',
        decide(input, config) {
          decided += 1
          return DEFAULT_POLICY.decide(input, config)
        },
      },
    })
    hosts.push(host)
    await accepted(await send(host, 'conv_p', { text: 'hello', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_p', 2)).toStrictEqual(['hello', 'counted'])
    expect(decided).toBe(1)
  })
})

describe('a resolver that returns a host context', () => {
  it('hands it to the turn its request starts', async () => {
    const store = driver()
    const seen: unknown[] = []
    const host = createHttpHost({
      driver: store,
      identity: () => ({ tenantId: 't1', principal: 'usr_1', hostContext: { owner: 'usr_1' } }),
      secretHashKey: SECRET_HASH_KEY,
      ...agent('noted'),
      guardrail: {
        id: 'see-host',
        version: '1',
        check: (input) => {
          seen.push(input.host)
          return { verdict: 'allow' }
        },
      },
    })
    hosts.push(host)
    await accepted(await send(host, 'conv_h', { text: 'hi', expectedHeadNodeId: null }))
    expect(await settledTexts(store, 'conv_h', 2)).toStrictEqual(['hi', 'noted'])
    expect(seen).toStrictEqual([{ owner: 'usr_1' }])
  })
})
