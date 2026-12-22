/**
 * Who may use which conversation, over the real routes.
 *
 * These run through the host's `fetch` handler with no socket. Every request
 * names its principal in a header, so a test can be two people at once.
 */

import { agentRunOptions, defineAgent } from '../agent/index.js'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import type { ConversationListPage } from '../client/index.js'
import { openConversation } from '../conversation/index.js'
import { conversationId, principalId, tenantId, traceId } from '../events/index.js'
import type { StorageDriver } from '../log/index.js'
import { MemoryDriver } from '../memory/index.js'
import { readStream } from '../run/index.js'
import { scriptedModel, type ScriptStep } from '../run/testing.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  startedByCaller,
  type ConversationAccessCheck,
  type ConversationAccessRequest,
} from './access.js'
import { createHttpHost, type HttpHost, type HttpHostOptions } from './host.js'

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }

const agent = defineAgent({
  name: 'notes',
  model: 'scripted-1',
  systemPrompt: 'You keep notes.',
  systemPromptVersion: 'notes@1',
})

interface Rig {
  readonly host: HttpHost
  readonly driver: StorageDriver
}

const open: HttpHost[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(open.splice(0).map((host) => host.close()))
})

function rig(
  over: Partial<HttpHostOptions> = {},
  script: readonly ScriptStep[] = [{ text: 'noted' }],
): Rig {
  const driver = new MemoryDriver()
  const options: HttpHostOptions = {
    ...agentRunOptions(agent, scriptedModel(script)),
    driver,
    secretHashKey: SECRET_HASH_KEY,
    identity: ({ headers }) => ({
      tenantId: headers.get('x-tenant') ?? 't1',
      principal: headers.get('x-user') ?? 'usr_ada',
    }),
    pollIntervalMs: 15,
  }
  const host = createHttpHost(Object.assign(options, over))
  open.push(host)
  return { host, driver }
}

interface Call {
  readonly as?: string
  readonly tenant?: string
  readonly body?: unknown
  readonly signal?: AbortSignal
}

function call(host: HttpHost, method: 'GET' | 'POST', path: string, by: Call = {}) {
  return host.fetch(
    new Request(`http://host${path}`, {
      method,
      headers: {
        [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
        'content-type': path.includes('/blobs') ? 'image/png' : 'application/json',
        'x-user': by.as ?? 'usr_ada',
        'x-tenant': by.tenant ?? 't1',
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(by.body ?? {}) }),
      ...(by.signal === undefined ? {} : { signal: by.signal }),
    }),
  )
}

async function say(host: HttpHost, id: string, text: string, by: Call = {}): Promise<string> {
  const sent = await call(host, 'POST', `/conversations/${id}/messages`, {
    ...by,
    body: { text, expectedHeadNodeId: null },
  })
  expect(sent.status).toBe(202)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host's own answer
  const { runId } = (await sent.json()) as { runId: string }
  return runId
}

async function settled(rigged: Rig, id: string, run: string, by: Call = {}): Promise<void> {
  await vi.waitFor(async () => {
    const state = await call(rigged.host, 'GET', `/runs/${run}?conversationId=${id}`, by)
    expect(await state.json()).toMatchObject({ finished: true })
  })
}

async function list(host: HttpHost, query = '', by: Call = {}): Promise<ConversationListPage> {
  const res = await call(host, 'GET', `/conversations${query}`, by)
  expect(res.status).toBe(200)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the host's own answer
  return (await res.json()) as ConversationListPage
}

const ids = (page: ConversationListPage): string[] =>
  page.conversations.map((row) => row.conversationId)

/** Reads a stream's text as it arrives. `ended` turns true when the host closes it. */
function reading(res: Response): { text: () => string; ended: () => boolean } {
  let text = ''
  let ended = false
  void (async () => {
    const decoder = new TextDecoder()
    try {
      for await (const chunk of res.body ?? []) text += decoder.decode(chunk, { stream: true })
    } catch {
      // The test aborted it.
    }
    ended = true
  })()
  return { text: () => text, ended: () => ended }
}

/** Every route that touches a conversation, as Sam would call it on Ada's. */
function everyRoute(run: string): readonly (readonly [string, 'GET' | 'POST', string, unknown])[] {
  const answer = { conversationId: 'conv_1', toolCallId: 'call_1' }
  return [
    ['read', 'GET', '/conversations/conv_1/stream', undefined],
    ['read', 'GET', '/conversations/conv_1/blobs?uri=blob:sha256:abc', undefined],
    ['read', 'GET', `/runs/${run}?conversationId=conv_1`, undefined],
    ['write', 'POST', '/conversations/conv_1/messages', { text: 'hi', expectedHeadNodeId: null }],
    ['write', 'POST', '/conversations/conv_1/blobs', 'bytes'],
    [
      'write',
      'POST',
      '/conversations/conv_1/branches',
      { text: 'hi', expectedHeadNodeId: null, fromNodeId: 'node_1', reason: 'edit' },
    ],
    [
      'write',
      'POST',
      '/conversations/conv_1/path',
      { expectedHeadNodeId: null, toNodeId: 'node_1' },
    ],
    ['write', 'POST', `/runs/${run}/tool-result`, { ...answer, result: { content: 'yes' } }],
    ['write', 'POST', `/runs/${run}/tool-decision`, { ...answer, decision: { approved: true } }],
    ['delete', 'POST', '/conversations/conv_1/deletion', { reason: 'user-request' }],
  ]
}

describe('canAccess', () => {
  it('refuses every route with a 403 and changes nothing', async () => {
    const rigged = rig({ canAccess: startedByCaller })
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')
    await settled(rigged, 'conv_1', run)
    const stream = {
      scope: 'conversation',
      tenantId: tenantId('t1'),
      conversationId: conversationId('conv_1'),
    } as const
    const before = await readStream(rigged.driver, stream)

    for (const [, method, path, body] of everyRoute(run)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- in order, so a failure names its route
      const res = await call(rigged.host, method, path, { as: 'usr_sam', body })
      expect(res.status, `${method} ${path}`).toBe(403)
      // oxlint-disable-next-line eslint/no-await-in-loop -- the same request
      expect(await res.json(), `${method} ${path}`).toStrictEqual({ error: 'access-denied' })
    }
    expect(await readStream(rigged.driver, stream)).toStrictEqual(before)
  })

  it('names the action each route needs, and who started the conversation', async () => {
    const asked: ConversationAccessRequest[] = []
    let allow = true
    const rigged = rig({
      identity: ({ headers }) => ({
        tenantId: 't1',
        principal: headers.get('x-user') ?? 'usr_ada',
        hostContext: { role: 'member' },
      }),
      canAccess: (request) => {
        asked.push(request)
        return allow
      },
    })
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')
    await settled(rigged, 'conv_1', run)
    expect(asked[0]).toStrictEqual({
      action: 'write',
      tenantId: 't1',
      principal: 'usr_ada',
      conversationId: 'conv_1',
      isNew: true,
      hostContext: { role: 'member' },
    })

    allow = false
    for (const [action, method, path, body] of everyRoute(run)) {
      asked.length = 0
      // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time, to match it to its question
      await call(rigged.host, method, path, { as: 'usr_sam', body })
      expect(asked, `${method} ${path}`).toStrictEqual([
        {
          action,
          tenantId: 't1',
          principal: 'usr_sam',
          conversationId: 'conv_1',
          isNew: false,
          startedBy: 'usr_ada',
          hostContext: { role: 'member' },
        },
      ])
    }
  })

  it('checks a cancel against the conversation of the run it names', async () => {
    // Only a run in flight can be cancelled, so this model never answers.
    const model = scriptedModel([{ text: 'noted' }])
    const rigged = rig({
      ...agentRunOptions(agent, {
        renderer: model.renderer,
        adapter: {
          providerId: model.adapter.providerId,
          send: (_request, { signal }) =>
            new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
            }),
        },
      }),
      canAccess: startedByCaller,
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')

    const denied = await call(rigged.host, 'POST', `/runs/${run}/cancel`, { as: 'usr_sam' })
    expect(denied.status).toBe(403)
    // Sam may read their own empty conversation, and Ada's run is not in it.
    const elsewhere = await call(rigged.host, 'GET', `/runs/${run}?conversationId=conv_sam`, {
      as: 'usr_sam',
    })
    expect(elsewhere.status).toBe(404)

    expect((await call(rigged.host, 'POST', `/runs/${run}/cancel`)).status).toBe(202)
  })

  it('checks a cancel that names its conversation before it says whether the run exists', async () => {
    const rigged = rig({ canAccess: startedByCaller })
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')
    await settled(rigged, 'conv_1', run)
    for (const id of [run, 'run_none']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time
      const denied = await call(rigged.host, 'POST', `/runs/${id}/cancel`, {
        as: 'usr_sam',
        body: { conversationId: 'conv_1' },
      })
      expect(denied.status).toBe(403)
    }
  })

  it('lets every user of a tenant into every conversation when it is left out', async () => {
    // The default the docs warn about. It is right for a tenant of one person.
    const rigged = rig()
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')
    await settled(rigged, 'conv_1', run)
    const sam = await call(rigged.host, 'GET', `/runs/${run}?conversationId=conv_1`, {
      as: 'usr_sam',
    })
    expect(sam.status).toBe(200)
  })

  it.each<[string, ConversationAccessCheck]>([
    // A check in plain JavaScript that forgot to compare, or to return.
    ['a truthy value', () => JSON.parse('"yes"')],
    ['nothing', () => JSON.parse('null')],
  ])('refuses when the check answers %s', async (_name, canAccess) => {
    const { host } = rig({ canAccess })
    expect((await call(host, 'GET', '/conversations/conv_1/stream')).status).toBe(403)
  })

  it('answers 500 and lets nobody in when the check throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host, driver } = rig({ canAccess: () => Promise.reject(new Error('db down')) })
    const sent = await call(host, 'POST', '/conversations/conv_1/messages', {
      body: { text: 'hi', expectedHeadNodeId: null },
    })
    expect(sent.status).toBe(500)
    expect(await driver.listTenants()).toStrictEqual([])
  })

  it('ends a stream opened before somebody else started the conversation', async () => {
    const { host } = rig({ canAccess: startedByCaller })
    const sam = reading(await call(host, 'GET', '/conversations/conv_1/stream', { as: 'usr_sam' }))
    const leaving = new AbortController()
    const ada = reading(
      await call(host, 'GET', '/conversations/conv_1/stream', { signal: leaving.signal }),
    )
    await vi.waitFor(() => {
      expect(sam.text()).toContain('caught-up')
      expect(ada.text()).toContain('caught-up')
    })

    await say(host, 'conv_1', 'my secret plan')
    await vi.waitFor(() => {
      expect(sam.ended()).toBe(true)
      expect(ada.text()).toContain('"finished"')
    })
    expect(ada.text()).toContain('my secret plan')
    expect(ada.ended()).toBe(false)
    expect(sam.text().match(/^event: .*$/gm)).toStrictEqual(['event: caught-up'])
    leaving.abort()
  })

  it('ends an open stream within a minute of access being taken away', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const readers = new Set(['usr_ada', 'usr_sam'])
    const rigged = rig({ canAccess: ({ principal }) => readers.has(principal) })
    const run = await say(rigged.host, 'conv_1', 'buy oat milk')
    await settled(rigged, 'conv_1', run)
    const sam = reading(
      await call(rigged.host, 'GET', '/conversations/conv_1/stream', { as: 'usr_sam' }),
    )
    await vi.waitFor(() => expect(sam.text()).toContain('caught-up'))

    await vi.advanceTimersByTimeAsync(60_000)
    expect(sam.ended()).toBe(false)

    readers.delete('usr_sam')
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(sam.ended()).toBe(true))
  })
})

describe('GET /conversations', () => {
  it("lists the caller's own conversations, most recent first, with what each was about", async () => {
    const rigged = rig()
    for (const [id, as, text] of [
      ['conv_1', 'usr_ada', 'buy oat milk'],
      ['conv_2', 'usr_sam', 'plan a party'],
      ['conv_3', 'usr_ada', 'water\n the   plants'],
    ] as const) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another, for the order
      const run = await say(rigged.host, id, text, { as })
      // oxlint-disable-next-line eslint/no-await-in-loop -- the same turn
      await settled(rigged, id, run)
    }

    const page = await list(rigged.host)
    expect(page).toStrictEqual({
      conversations: [
        {
          conversationId: 'conv_3',
          preview: 'water the plants',
          startedAt: expect.any(Number),
          lastActivity: expect.any(Number),
          archived: false,
          agent: 'notes',
        },
        expect.objectContaining({ conversationId: 'conv_1', preview: 'buy oat milk' }),
      ],
    })
    // The list never says who started a conversation, the same as the stream.
    expect(JSON.stringify(page)).not.toContain('usr_')
    expect(ids(await list(rigged.host, '', { tenant: 't2' }))).toStrictEqual([])
  })

  it('drops each conversation canAccess refuses, and pages past it', async () => {
    const asked: string[] = []
    const { host } = rig({
      conversationList: 'tenant',
      canAccess: ({ action, conversationId: id, isNew }) => {
        if (!isNew) asked.push(`${action} ${id}`)
        return isNew || id !== 'conv_2'
      },
    })
    await say(host, 'conv_1', 'one', { as: 'usr_ada' })
    await say(host, 'conv_2', 'two', { as: 'usr_sam' })
    await say(host, 'conv_3', 'three', { as: 'usr_sam' })
    // Every run is over before the pages are read, so nothing moves.
    await vi.waitFor(async () => {
      const all = await list(host)
      expect(ids(all).toSorted()).toStrictEqual(['conv_1', 'conv_3'])
    })
    expect(asked).toContain('read conv_2')

    const seen: string[] = []
    let cursor = ''
    for (let page = 0; page < 5; page += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each page names where the next starts
      const { conversations, nextCursor } = await list(host, `?limit=1${cursor}`)
      seen.push(...conversations.map((row) => row.conversationId))
      if (nextCursor === undefined) break
      cursor = `&cursor=${nextCursor}`
    }
    expect(seen.toSorted()).toStrictEqual(['conv_1', 'conv_3'])
  })

  it('shows the whole tenant to anyone in it with tenant and no canAccess', async () => {
    const { host } = rig({ conversationList: 'tenant' })
    await say(host, 'conv_1', 'one', { as: 'usr_ada' })
    expect(ids(await list(host, '', { as: 'usr_sam' }))).toStrictEqual(['conv_1'])
  })

  it('lists one agent, and none this host does not serve', async () => {
    const run = agentRunOptions(agent, scriptedModel([{ text: 'ok' }]))
    const { agent: _, ...unnamed } = run
    const driver = new MemoryDriver()
    const shared = {
      driver,
      secretHashKey: SECRET_HASH_KEY,
      identity: () => ({ tenantId: 't1', principal: 'usr_ada' }),
    }
    const both = createHttpHost({
      ...shared,
      agents: { notes: unnamed, weather: unnamed },
      defaultAgent: 'notes',
    })
    open.push(both)
    for (const name of ['notes', 'weather']) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
      const sent = await call(both, 'POST', `/conversations/conv_${name}/messages`, {
        body: { text: 'hi', expectedHeadNodeId: null, agent: name },
      })
      expect(sent.status).toBe(202)
    }
    expect(ids(await list(both)).toSorted()).toStrictEqual(['conv_notes', 'conv_weather'])
    expect(ids(await list(both, '?agent=weather'))).toStrictEqual(['conv_weather'])
    expect((await call(both, 'GET', '/conversations?agent=nobody')).status).toBe(400)

    const one = createHttpHost({ ...shared, ...unnamed, agent: 'weather' })
    open.push(one)
    expect(ids(await list(one))).toStrictEqual(['conv_weather'])
  })

  it('leaves archived conversations out unless asked', async () => {
    const rigged = rig()
    const run = await say(rigged.host, 'conv_1', 'one')
    await settled(rigged, 'conv_1', run)
    const writer = await openConversation(
      rigged.driver,
      { tenantId: tenantId('t1'), conversationId: conversationId('conv_1') },
      { secretHashKey: SECRET_HASH_KEY },
    )
    await writer.archive({
      traceId: traceId('trace_1'),
      initiator: 'user',
      principal: principalId('usr_ada'),
    })
    await writer.close()

    expect(ids(await list(rigged.host))).toStrictEqual([])
    expect(ids(await list(rigged.host, '?archived=include'))).toStrictEqual(['conv_1'])
    expect(ids(await list(rigged.host, '?archived=only'))).toStrictEqual(['conv_1'])
  })

  it.each(['?limit=0', '?limit=101', '?limit=ten', '?cursor=-1', '?cursor=x', '?archived=maybe'])(
    'answers 400 for %s',
    async (query) => {
      const { host } = rig()
      expect((await call(host, 'GET', `/conversations${query}`)).status).toBe(400)
    },
  )

  it('answers 501 when the driver cannot list by recency', async () => {
    const driver: StorageDriver = new MemoryDriver()
    Object.defineProperty(driver, 'listRecentConversations', { value: undefined })
    const { host } = rig({ driver })
    expect((await call(host, 'GET', '/conversations')).status).toBe(501)
  })
})

describe('two tenants whose ids run together', () => {
  it("never hands one tenant another tenant's open conversation", async () => {
    // Tenant `a` with conversation `b:c`, and tenant `a:b` with conversation
    // `c`. Joined with a colon both are `a:b:c`, and the host would write `a`'s
    // message into the conversation it holds open for `a:b`.
    const rigged = rig()
    const run = await say(rigged.host, 'c', 'for a:b only', { tenant: 'a:b' })
    await settled(rigged, 'c', run, { tenant: 'a:b' })

    await say(rigged.host, encodeURIComponent('b:c'), 'hello', { tenant: 'a' })
    const mine = await list(rigged.host, '', { tenant: 'a' })
    expect(mine.conversations.map((row) => row.preview)).toStrictEqual(['hello'])
    const theirs = await list(rigged.host, '', { tenant: 'a:b' })
    expect(theirs.conversations.map((row) => row.preview)).toStrictEqual(['for a:b only'])
  })
})
