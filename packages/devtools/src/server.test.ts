import type { AddressInfo } from 'node:net'
import { openConversation } from '@rharvey/whorl/conversation'
import { principalId, tenantId, traceId } from '@rharvey/whorl/events'
import { agentRunOptions, defineAgent } from '@rharvey/whorl'
import { inlineText, type ProposalHook } from '@rharvey/whorl/run'
import { proposalHookRegistry } from '@rharvey/whorl/run/advanced'
import { SqliteDriver } from '@rharvey/whorl/sqlite'
import { scriptedModel as modelProvider } from '@rharvey/whorl/testing'
import { toolRegistry } from '@rharvey/whorl/tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APPROVE,
  jsonRenderer,
  PRINCIPAL,
  recordTurn,
  MODEL_SETTINGS,
  scriptedModel,
  SCOPE,
  SECRET_HASH_KEY,
  TENANT,
} from './fixtures.test-support.js'
import { createDevtoolsServer, type DevtoolsServer } from './server.js'

function addressOf(server: { address(): string | AddressInfo | null }): AddressInfo {
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return address
}

async function getFrom(port: number, path: string): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`)
  return { status: response.status, body: await response.json() }
}

async function postTo(
  port: number,
  path: string,
  body: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

interface Tail {
  /** Every frame the server has sent, in order, without their blank-line ending. */
  readonly frames: readonly string[]
  close(): void
  /** Settles when the connection ends, however it ends. */
  readonly done: Promise<void>
}

/** Opens a live tail and collects what comes down it. */
async function openTail(port: number): Promise<Tail> {
  const stop = new AbortController()
  const response = await fetch(
    `http://127.0.0.1:${port}/conversations/${SCOPE.conversationId}/stream?tenant=${TENANT}`,
    { signal: stop.signal },
  )
  const body = response.body
  if (body === null) throw new Error('the stream carried no body')

  const frames: string[] = []
  const done = (async () => {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let held = ''
    try {
      for (;;) {
        // Reading one live stream, one chunk at a time.
        // oxlint-disable-next-line eslint/no-await-in-loop
        const { value, done: finished } = await reader.read()
        if (finished) return
        held += decoder.decode(value, { stream: true })
        let end = held.indexOf('\n\n')
        while (end !== -1) {
          frames.push(held.slice(0, end))
          held = held.slice(end + 2)
          end = held.indexOf('\n\n')
        }
      }
    } catch {
      // Aborted here, or the server ended it. Either way the tail is over.
    }
  })()

  return { frames, close: () => stop.abort(), done }
}

/** The head once the run started by a send has stopped moving it. */
async function settledHead(port: number): Promise<string> {
  let last = ''
  for (let attempt = 0; attempt < 100; attempt += 1) {
    // Each look has to see what the one before it left — that is the whole
    // point of asking again.
    // oxlint-disable-next-line eslint/no-await-in-loop
    const tree = await getFrom(port, `/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const head = (tree.body as { head?: string }).head ?? ''
    if (head !== '' && head === last) return head
    last = head
    // oxlint-disable-next-line eslint/no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('the head never settled')
}

/** A `branch.created` payload's `fromNodeId`, read off an event's `unknown` payload. */
function fromNodeIdOf(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
  const fromNodeId = (payload as Record<string, unknown>)['fromNodeId']
  return typeof fromNodeId === 'string' ? fromNodeId : undefined
}

describe('createDevtoolsServer', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  const get = (path: string) => getFrom(port, path)
  const post = (path: string, body: unknown) => postTo(port, path, body)

  it('listen() binds loopback by default', async () => {
    const another = createDevtoolsServer({ driver })
    try {
      expect(addressOf(await another.listen(0)).address).toBe('127.0.0.1')
    } finally {
      await another.close()
    }
  })

  it('answers 400 with a code when no tenant is named and the database cannot supply one', async () => {
    // Nothing has been written yet, so the database holds no tenant.
    const empty = await get('/conversations')
    expect(empty.status).toBe(400)
    expect(empty.body).toEqual({
      error: 'this database holds no streams for any tenant',
      code: 'no-tenants',
    })

    // Naming a tenant is all an empty database needs.
    const named = await get('/conversations?tenant=t_first')
    expect(named.status).toBe(200)
    expect(named.body).toMatchObject({ conversations: [], matched: 0 })

    vi.spyOn(driver, 'listTenants').mockResolvedValue([TENANT, tenantId('t_other')])
    const several = await get('/conversations')
    expect(several.status).toBe(400)
    expect(several.body).toMatchObject({ code: 'ambiguous-tenant' })
  })

  it('lists tenants with when each was last active', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status, body } = await get('/tenants')
    expect(status).toBe(200)
    expect(body).toEqual({ tenants: [{ tenantId: TENANT, lastActivity: expect.any(Number) }] })
  })

  it('labels a tenant the way the host asks', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const labeled = createDevtoolsServer({ driver, labelTenant: () => 'Acme Corp' })
    try {
      const { body } = await getFrom(addressOf(await labeled.listen(0)).port, '/tenants')
      expect(body).toEqual({
        tenants: [{ tenantId: TENANT, label: 'Acme Corp', lastActivity: expect.any(Number) }],
      })
    } finally {
      await labeled.close()
    }
  })

  it('a conversation listing says what each was about and when it last changed', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { body } = await get(`/conversations?tenant=${TENANT}`)
    expect(body).toEqual({
      conversations: [
        expect.objectContaining({
          conversationId: SCOPE.conversationId,
          preview: 'hello',
          lastActivity: expect.any(Number),
        }),
      ],
      matched: 1,
      agents: [],
    })
  })

  it('a conversation listing takes text, a time and a limit', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const found = await get(`/conversations?tenant=${TENANT}&q=HI%20THERE&limit=5`)
    expect(found.body).toMatchObject({ matched: 1 })

    const missed = await get(`/conversations?tenant=${TENANT}&q=goodbye`)
    expect(missed.body).toMatchObject({ conversations: [], matched: 0 })

    const future = await get(`/conversations?tenant=${TENANT}&since=2999-01-01`)
    expect(future.body).toMatchObject({ conversations: [], matched: 0 })

    const bad = await get(`/conversations?tenant=${TENANT}&limit=none`)
    expect(bad.status).toBe(400)
  })

  it('serves a conversation tree', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status, body } = await get(`/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
    expect(status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    expect((body as { nodes: unknown[] }).nodes).toHaveLength(2)
  })

  // The conversation screen asks this on the way in, and answers it by drawing
  // nothing when every list is empty. So an empty answer and a broken
  // route look the same on screen, and only a check here can tell them apart.
  it('answers health with its lists, all empty on a healthy conversation', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status, body } = await get(
      `/health?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(200)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const report = body as Record<string, unknown>
    expect(report.stalledRuns).toEqual([])
    expect(report.expiredSuspensions).toEqual([])
    // Nothing has saved a place on this stream, so no reader is behind and
    // the server named no reader it expected.
    expect(report.readerLag).toEqual([])
    expect(report.notStarted).toEqual([])
    // No fault file was given, so the field is absent rather than empty: "no
    // faults" and "nobody said where to look" are different answers.
    expect(report).not.toHaveProperty('faults')
  })

  it('a run route with no matching run answers 200 with an empty run — not a thrown 500', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const { status } = await get(
      `/runs/run_does_not_exist/trace?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(200)
  })

  it('verify with no host configured answers 501, not a crash', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const runs = await get(`/conversations/${SCOPE.conversationId}/runs?tenant=${TENANT}`)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (runs.body as { runs: { runId: string }[] }).runs[0]?.runId

    const { status } = await get(
      `/runs/${runId}/verify?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(501)
  })

  it('verify with only a renderer checks the context, and the write routes stay shut', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')
    const reader = createDevtoolsServer({ driver, renderer: jsonRenderer })
    try {
      const readerPort = addressOf(await reader.listen(0)).port
      const runs = await getFrom(
        readerPort,
        `/conversations/${SCOPE.conversationId}/runs?tenant=${TENANT}`,
      )
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
      const runId = (runs.body as { runs: { runId: string }[] }).runs[0]?.runId

      const verified = await getFrom(
        readerPort,
        `/runs/${runId}/verify?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
      )
      expect(verified.status).toBe(200)
      expect(verified.body).toMatchObject({ status: 'clean' })

      const sent = await postTo(
        readerPort,
        `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`,
        { principal: PRINCIPAL, text: 'hello again', expectedHeadNodeId: null },
      )
      expect(sent.status).toBe(501)
    } finally {
      await reader.close()
    }
  })

  it('host records answer empty with no provider, and with one list what the host keeps', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'sunny' }]), 'forecast?')
    const none = await get(`/conversations/${SCOPE.conversationId}/host-records?tenant=${TENANT}`)
    expect(none).toEqual({ status: 200, body: { hostRecords: [] } })

    const keeping = createDevtoolsServer({
      driver,
      hostRecords: async (_scope, runIds) =>
        runIds.map((id) => ({
          id: `call_${String(id)}`,
          ts: 1,
          runId: id,
          toolCallId: 'call_forecast',
          kind: 'search',
          label: 'forecast-api',
          costUsd: 0.002,
        })),
    })
    try {
      const keepingPort = addressOf(await keeping.listen(0)).port
      const listed = await getFrom(
        keepingPort,
        `/conversations/${SCOPE.conversationId}/host-records?tenant=${TENANT}`,
      )
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
      const records = (listed.body as { hostRecords: { runId: string }[] }).hostRecords
      expect(records).toHaveLength(1)

      const forRun = await getFrom(
        keepingPort,
        `/runs/${records[0]?.runId}/host-records?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
      )
      expect(forRun.body).toEqual(listed.body)

      // The timeline carries the same records inside its run reports.
      const timeline = await getFrom(
        keepingPort,
        `/conversations/${SCOPE.conversationId}/events?tenant=${TENANT}`,
      )
      expect(timeline.body).toMatchObject({
        hostRecords: { state: 'read', records: 1 },
        reports: [{ cost: { hostRecords: { stated: 1 } } }],
      })

      // The conversation's report route answers with the rollup the timeline carries.
      const rolled = await getFrom(
        keepingPort,
        `/conversations/${SCOPE.conversationId}/report?tenant=${TENANT}`,
      )
      expect(rolled.status).toBe(200)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
      expect(rolled.body).toEqual((timeline.body as { report: unknown }).report)
      expect(rolled.body).toMatchObject({
        hostRecords: { state: 'read', records: 1 },
        cost: { hostRecords: { stated: 1 } },
        runs: [{ sequence: 1 }],
      })

      // The trace route answers what `whorl runs trace` prints, records and all.
      const traced = await getFrom(
        keepingPort,
        `/runs/${records[0]?.runId}/trace?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
      )
      expect(traced.body).toMatchObject({ hostRecords: records })
    } finally {
      await keeping.close()
    }
  })

  it('answers a run report, and 404 for a run the conversation does not hold', async () => {
    const runId = await recordTurn(driver, scriptedModel([{ text: 'sunny' }]), 'forecast?')
    const { status, body } = await get(
      `/runs/${runId}/report?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(status).toBe(200)
    expect(body).toMatchObject({
      report: { runId, outcome: 'completed' },
      hostRecords: { state: 'none' },
    })

    const missing = await get(
      `/runs/run_missing/report?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(missing.status).toBe(404)
  })

  it('an unknown route answers 404 as JSON', async () => {
    const { status, body } = await get('/nonsense')
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'not-found' })
  })

  it('sending a message with no host configured answers 501', async () => {
    const { status } = await post(`/conversations/${SCOPE.conversationId}/messages`, {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    expect(status).toBe(501)
  })
})

describe('sending a message', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  const host = {
    renderer: jsonRenderer,
    adapter: scriptedModel([{ text: 'hi there' }]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
    },
    secretHashKey: SECRET_HASH_KEY,
  }

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver, host })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  const send = (body: unknown) =>
    postTo(port, `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`, body)

  it('uploads a file, sends it with a message, and serves it back', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6])
    const uploaded = await fetch(
      `http://127.0.0.1:${port}/conversations/${SCOPE.conversationId}/blobs?tenant=${TENANT}&name=cat.png`,
      { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png },
    )
    expect(uploaded.status).toBe(201)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const file = (await uploaded.json()) as { uri: string; mediaType: string; name: string }
    expect(file).toMatchObject({ mediaType: 'image/png', name: 'cat.png' })

    const { status } = await send({
      principal: PRINCIPAL,
      text: '',
      expectedHeadNodeId: null,
      files: [file],
    })
    expect(status).toBe(202)

    const served = await fetch(
      `http://127.0.0.1:${port}/conversations/${SCOPE.conversationId}/blobs?tenant=${TENANT}&uri=${encodeURIComponent(file.uri)}`,
    )
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(served.headers.get('content-security-policy')).toContain('sandbox')
    expect(new Uint8Array(await served.arrayBuffer())).toStrictEqual(png)
  })

  it('refuses an upload of a type it does not take, and a message naming no stored file', async () => {
    const refused = await fetch(
      `http://127.0.0.1:${port}/conversations/${SCOPE.conversationId}/blobs?tenant=${TENANT}`,
      { method: 'POST', headers: { 'Content-Type': 'text/html' }, body: '<b>x</b>' },
    )
    expect(refused.status).toBe(415)
    const { status } = await send({
      principal: PRINCIPAL,
      text: 'look',
      expectedHeadNodeId: null,
      files: [{ uri: 'blob:sha256:00', mediaType: 'image/png' }],
    })
    expect(status).toBe(400)
  })

  it('says something into an empty conversation and starts a run', async () => {
    const { status, body } = await send({
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })

    expect(status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const sent = body as { ok: boolean; runId: string; head: string }
    expect(sent.ok).toBe(true)
    expect(sent.runId).toMatch(/^run_/)

    // The message is on disk before the answer goes out, so it is already
    // readable — the run's own events land after, in their own time.
    const events = await getFrom(
      port,
      `/conversations/${SCOPE.conversationId}/events?tenant=${TENANT}`,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const timeline = events.body as { events: { type: string }[] }
    expect(timeline.events.some((each) => each.type === 'message.appended')).toBe(true)
  })

  it('refuses a message that names a head which has moved', async () => {
    await send({ principal: PRINCIPAL, text: 'first', expectedHeadNodeId: null })

    // Still claiming the conversation is empty, which it no longer is.
    const { status, body } = await send({
      principal: PRINCIPAL,
      text: 'second',
      expectedHeadNodeId: null,
    })
    expect(status).toBe(409)
    expect(body).toMatchObject({ ok: false, reason: 'stale-head' })
  })

  it('takes a second message once it names where the answer left the head', async () => {
    await send({ principal: PRINCIPAL, text: 'first', expectedHeadNodeId: null })

    // The head the send answered with is the message just sent, and the run is
    // about to move it again onto its reply. So the head to name next is the
    // one the tree has once the run has finished, not the one sent back.
    const head = await settledHead(port)

    const { status } = await send({
      principal: PRINCIPAL,
      text: 'second',
      expectedHeadNodeId: head,
    })
    expect(status).toBe(202)
  })

  it('will not take a message with no head claim at all', async () => {
    const { status } = await send({ principal: PRINCIPAL, text: 'hello' })
    expect(status).toBe(400)
  })

  it('replies to an earlier node by cutting a branch there', async () => {
    // The response to the first send names the user message it just appended —
    // the node the second line of conversation forks from, before the run's
    // reply moves the head past it.
    const first = await send({ principal: PRINCIPAL, text: 'first', expectedHeadNodeId: null })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const firstNodeId = (first.body as { head: string }).head

    const head = await settledHead(port)
    const { status, body } = await send({
      principal: PRINCIPAL,
      text: 'a second line from the start',
      expectedHeadNodeId: head,
      fork: { fromNodeId: firstNodeId, reason: 'fork' },
    })
    expect(status).toBe(202)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    expect((body as { ok: boolean }).ok).toBe(true)

    const events = await getFrom(
      port,
      `/conversations/${SCOPE.conversationId}/events?tenant=${TENANT}`,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const timeline = events.body as { events: { type: string; payload?: unknown }[] }
    expect(
      timeline.events.some(
        (each) => each.type === 'branch.created' && fromNodeIdOf(each.payload) === firstNodeId,
      ),
    ).toBe(true)
  })

  it('rejects a fork naming a reason outside the vocabulary', async () => {
    const first = await send({ principal: PRINCIPAL, text: 'first', expectedHeadNodeId: null })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const firstNodeId = (first.body as { head: string }).head
    const head = await settledHead(port)

    const { status } = await send({
      principal: PRINCIPAL,
      text: 'nope',
      expectedHeadNodeId: head,
      fork: { fromNodeId: firstNodeId, reason: 'not-a-real-reason' },
    })
    expect(status).toBe(400)
  })
})

const path = (verb: string) => `/conversations/${SCOPE.conversationId}/${verb}?tenant=${TENANT}`

describe('archiving a conversation', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  const host = {
    renderer: jsonRenderer,
    adapter: scriptedModel([{ text: 'hi there' }, { text: 'again' }]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
    },
    secretHashKey: SECRET_HASH_KEY,
  }

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver, host })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  const list = async (archived?: string) =>
    (
      await getFrom(
        port,
        `/conversations?tenant=${TENANT}${archived === undefined ? '' : `&archived=${archived}`}`,
      )
    ).body

  it('hides an archived conversation from the list until asked, and unarchive brings it back', async () => {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await settledHead(port)

    const archived = await postTo(port, path('archive'), { principal: PRINCIPAL })
    expect(archived).toEqual({ status: 200, body: { ok: true, archived: true, changed: true } })
    expect(await list()).toMatchObject({ conversations: [], matched: 0 })
    expect(await list('only')).toMatchObject({ matched: 1, conversations: [{ archived: true }] })
    expect(await list('include')).toMatchObject({ matched: 1 })
    const tree = await getFrom(port, `/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
    expect(tree.body).toMatchObject({ archived: true })

    // Asking again is not an error, and writes nothing.
    const again = await postTo(port, path('archive'), { principal: PRINCIPAL })
    expect(again.body).toEqual({ ok: true, archived: true, changed: false })

    const back = await postTo(port, path('unarchive'), { principal: PRINCIPAL })
    expect(back.body).toEqual({ ok: true, archived: false, changed: true })
    expect(await list()).toMatchObject({ matched: 1, conversations: [{ archived: false }] })
  })

  it('a new message unarchives the conversation', async () => {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    const head = await settledHead(port)
    await postTo(port, path('archive'), { principal: PRINCIPAL })

    const sent = await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'one more thing',
      expectedHeadNodeId: head,
    })
    expect(sent.status).toBe(202)
    expect(await list()).toMatchObject({ matched: 1, conversations: [{ archived: false }] })
  })

  it('will not archive a conversation nobody wrote to, and needs a principal', async () => {
    const missing = await postTo(port, path('archive'), { principal: PRINCIPAL })
    expect(missing).toEqual({ status: 404, body: { ok: false, reason: 'not-found' } })
    expect(await driver.listStreams(SCOPE)).toEqual([])

    const unnamed = await postTo(port, path('archive'), {})
    expect(unnamed.status).toBe(400)
  })

  it('keeps writing after another process took the conversation’s writer', async () => {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    const head = await settledHead(port)

    // What `whorl conversations archive` does from a second process: open the
    // conversation, which makes the server's open writer stale.
    const outside = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    await outside.archive({
      traceId: traceId('trace_cli'),
      initiator: 'user',
      principal: principalId('devtools'),
    })
    await outside.close()

    const sent = await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'still listening?',
      expectedHeadNodeId: head,
    })
    expect(sent.status).toBe(202)
    expect(await list()).toMatchObject({ matched: 1, conversations: [{ archived: false }] })
  })

  it('takes a message after another process wrote one, and names the real head when it refuses', async () => {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await settledHead(port)

    const context = {
      traceId: traceId('trace_app'),
      initiator: 'user' as const,
      principal: principalId('app'),
    }
    const app = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    const say = async (text: string): Promise<string> => {
      const said = await app.appendMessage({
        ...context,
        expectedHeadNodeId: app.head,
        role: 'user',
        parts: [inlineText(text, ['user-content'])],
      })
      if (!said.ok) throw new Error(`expected the write to land, got ${said.reason}`)
      return said.head
    }

    const refusedAt = async (): Promise<unknown> =>
      (
        await postTo(port, path('messages'), {
          principal: PRINCIPAL,
          text: 'too late',
          expectedHeadNodeId: null,
        })
      ).body
    const first = await say('from the app')
    expect(await refusedAt()).toMatchObject({ reason: 'stale-head', actualHead: first })
    // The refusal wrote nothing, so the app still has the conversation.
    const second = await say('still the app')

    const sent = await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'from the dev tools',
      expectedHeadNodeId: second,
    })
    expect(sent.status).toBe(202)
  })

  it('archives again after another process unarchived the conversation', async () => {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await settledHead(port)
    await postTo(port, path('archive'), { principal: PRINCIPAL })

    const outside = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    await outside.unarchive({
      traceId: traceId('trace_cli'),
      initiator: 'user',
      principal: principalId('devtools'),
    })
    await outside.close()

    const again = await postTo(port, path('archive'), { principal: PRINCIPAL })
    expect(again.body).toEqual({ ok: true, archived: true, changed: true })
    expect(await list('only')).toMatchObject({ matched: 1 })
  })

  it('answers 501 with no host', async () => {
    const readOnly = createDevtoolsServer({ driver })
    try {
      const readPort = addressOf(await readOnly.listen(0)).port
      const { status } = await postTo(readPort, path('archive'), { principal: PRINCIPAL })
      expect(status).toBe(501)
    } finally {
      await readOnly.close()
    }
  })
})

describe('deleting a conversation', () => {
  let driver: SqliteDriver

  const host = {
    renderer: jsonRenderer,
    adapter: scriptedModel([{ text: 'hi there' }]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
    },
    secretHashKey: SECRET_HASH_KEY,
  }

  beforeEach(() => {
    driver = new SqliteDriver({ path: ':memory:' })
  })

  afterEach(async () => {
    await driver.close()
  })

  async function serve(
    options: Partial<Parameters<typeof createDevtoolsServer>[0]>,
    use: (port: number) => Promise<void>,
  ): Promise<void> {
    const server = createDevtoolsServer({ driver, ...options })
    try {
      await use(addressOf(await server.listen(0)).port)
    } finally {
      await server.close()
    }
  }

  async function seed(port: number): Promise<void> {
    await postTo(port, path('messages'), {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await settledHead(port)
  }

  it('marks, erases the streams and calls the erasers when nothing is behind', async () => {
    const erased: string[] = []
    const erasers = [
      {
        name: 'notes',
        erase: (scope: { conversationId: string }) => {
          erased.push(scope.conversationId)
          return Promise.resolve(2)
        },
      },
    ]
    // No reader has saved a place, so the default list waits for none.
    await serve({ host, erasers }, async (port) => {
      await seed(port)
      expect((await getFrom(port, '/capabilities')).body).toEqual({
        write: true,
        delete: true,
        agents: [{ model: 'fake-model' }],
      })

      const deleted = await postTo(port, path('delete'), { principal: PRINCIPAL })
      expect(deleted).toEqual({
        status: 200,
        body: { ok: true, destroyed: true, erased: [{ name: 'notes', removed: 2 }] },
      })
      expect(erased).toEqual([SCOPE.conversationId])
      expect(await driver.listStreams(SCOPE)).toEqual([])
      const listed = await getFrom(port, `/conversations?tenant=${TENANT}&deleted=include`)
      expect(listed.body).toMatchObject({ conversations: [], matched: 0 })

      // Gone, so a second delete has nothing to find.
      const again = await postTo(port, path('delete'), { principal: PRINCIPAL })
      expect(again.status).toBe(404)

      // The id cannot start a new conversation, and the answer says why.
      const reused = await postTo(port, path('messages'), {
        principal: PRINCIPAL,
        text: 'hello again',
        expectedHeadNodeId: null,
      })
      expect(reused.status).toBe(410)
      expect(reused.body).toMatchObject({ ok: false, reason: 'destroyed' })
      expect(JSON.stringify(reused.body)).toContain('cannot be used again')
    })
  })

  it('lists the skills a person may call, sends one, and refuses any other', async () => {
    const model = modelProvider({ text: 'done' })
    const agent = defineAgent({
      model: 'fake-model',
      systemPrompt: 'be terse',
      skills: [
        {
          name: 'refund-help',
          description: 'Explains a refund.',
          calledBy: 'person',
          version: '1',
          instructions: () => 'Give the date it arrives.',
        },
        { name: 'house-tone', description: 'How we write.', instructions: () => 'Be brief.' },
      ],
    })
    const skilled = { ...agentRunOptions(agent, model), secretHashKey: SECRET_HASH_KEY }
    await serve({ host: skilled }, async (port) => {
      expect((await getFrom(port, '/capabilities')).body).toMatchObject({
        agents: [{ skills: [{ name: 'refund-help', description: 'Explains a refund.' }] }],
      })
      const send = (skill: unknown) =>
        postTo(port, path('messages'), {
          principal: PRINCIPAL,
          text: '',
          expectedHeadNodeId: null,
          skill,
        })
      const refused = await send('house-tone')
      expect(refused.status).toBe(400)
      expect(JSON.stringify(refused.body)).toContain('house-tone')
      expect((await send(['refund-help'])).status).toBe(400)
      expect((await send('')).status).toBe(400)
      expect((await send('refund-help')).status).toBe(202)
      await settledHead(port)
      expect(JSON.stringify(model.requests[0])).toContain('Give the date it arrives.')
      const tree = await getFrom(port, `/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
      expect(tree.body).toMatchObject({
        nodes: [{ parts: [], skill: { name: 'refund-help', version: '1' } }, {}],
      })
      // A branch from the first message calls a skill the same way.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the tree view this server just answered with
      const { head, nodes } = tree.body as { head: string; nodes: { nodeId: string }[] }
      const branched = await postTo(port, path('messages'), {
        principal: PRINCIPAL,
        text: 'order 12',
        expectedHeadNodeId: head,
        skill: 'refund-help',
        fork: { fromNodeId: nodes[0]?.nodeId, reason: 'fork' },
      })
      expect(branched.status).toBe(202)
      const after = await getFrom(port, `/conversations/${SCOPE.conversationId}?tenant=${TENANT}`)
      expect(JSON.stringify(after.body)).toContain('"skill":{"name":"refund-help"')
    })
  })

  it('leaves the conversation marked and hidden while a reader is behind', async () => {
    await serve({ host, readers: ['audit'] }, async (port) => {
      await seed(port)
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      const answer = postTo(port, path('delete'), { principal: PRINCIPAL })
      // The server looks a few times, half a second apart, before it answers.
      for (let look = 0; look < 6; look += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await vi.advanceTimersByTimeAsync(500)
      }
      vi.useRealTimers()
      expect(await answer).toEqual({
        status: 200,
        body: { ok: true, destroyed: false, waitingOn: ['audit'] },
      })
      expect(await getFrom(port, `/conversations?tenant=${TENANT}`)).toMatchObject({
        body: { matched: 0 },
      })
      expect(await getFrom(port, `/conversations?tenant=${TENANT}&deleted=only`)).toMatchObject({
        body: { matched: 1, conversations: [{ deleted: true }] },
      })
    })
  })

  it('waits for every reader that has saved a place when none are named', async () => {
    await serve({ host }, async (port) => {
      await seed(port)
      // A reader of the host's that has read only the first event.
      const [stream] = await driver.listStreams(SCOPE)
      if (stream === undefined) throw new Error('seed wrote no stream')
      await driver.saveCheckpoint('audit', stream, 1)

      vi.useFakeTimers({ toFake: ['setTimeout'] })
      const answer = postTo(port, path('delete'), { principal: PRINCIPAL })
      for (let look = 0; look < 6; look += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop
        await vi.advanceTimersByTimeAsync(500)
      }
      vi.useRealTimers()
      expect(await answer).toEqual({
        status: 200,
        body: { ok: true, destroyed: false, waitingOn: ['audit'] },
      })
    })
  })
})

describe('sending a message to an agent with slots', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number
  const hookScopes: string[] = []

  // A notes app: before every step, a hook puts the user's settings in a slot.
  const loadSettings: ProposalHook = {
    id: 'load-settings',
    version: '1',
    run: async (context) => {
      hookScopes.push(context.scope.conversationId)
      await context.propose({
        op: 'state.set',
        slot: 'settings',
        scope: 'conversation',
        initiator: 'system',
        member: { kind: 'value', value: inlineText('units: metric') },
      })
    },
  }

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({
      driver,
      host: {
        renderer: jsonRenderer,
        adapter: scriptedModel([{ text: 'noted' }]),
        model: 'fake-model',
        modelSettings: MODEL_SETTINGS,
        assembly: {
          budgetLimit: 100_000,
          systemPrompt: { text: 'be terse', version: 'fixture@1' },
        },
        slots: {
          declarations: [
            {
              name: 'settings',
              shape: 'register',
              member: 'value',
              scope: 'conversation',
              addBy: ['system'],
              removeBy: ['system'],
              onRemoved: 'silent',
            },
          ],
        },
        hooks: proposalHookRegistry([loadSettings]),
        secretHashKey: SECRET_HASH_KEY,
      },
    })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  it('runs the hooks and records the slot write the turn sees', async () => {
    const { status } = await postTo(
      port,
      `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`,
      { principal: PRINCIPAL, text: 'hello', expectedHeadNodeId: null },
    )
    expect(status).toBe(202)
    await settledHead(port)

    expect(hookScopes).toContain(SCOPE.conversationId)
    const events = await getFrom(
      port,
      `/conversations/${SCOPE.conversationId}/events?tenant=${TENANT}`,
    )
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const timeline = events.body as { events: { type: string }[] }
    expect(timeline.events.map((each) => each.type)).toContain('context.state.appended')
  })

  it('shows the slot member each step put in front of the model, and the request it went out in', async () => {
    await postTo(port, `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`, {
      principal: PRINCIPAL,
      text: 'hello',
      expectedHeadNodeId: null,
    })
    await settledHead(port)
    const runs = await getFrom(port, `/conversations/${SCOPE.conversationId}/runs?tenant=${TENANT}`)
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (runs.body as { runs: { runId: string }[] }).runs[0]?.runId

    const slots = await getFrom(
      port,
      `/runs/${runId}/slots?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(slots.status).toBe(200)

    const request = await getFrom(
      port,
      `/runs/${runId}/steps/0/request?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
    )
    expect(request.status).toBe(200)
    expect(request.body).toMatchObject({ stepIndex: 0, status: 'match' })
    expect(JSON.stringify(request.body)).toContain('units: metric')
    expect(slots.body).toMatchObject({
      steps: [
        {
          stepIndex: 0,
          slots: [
            {
              slot: 'settings',
              // Shown inside its tag, as the model read it.
              members: [
                {
                  shown: {
                    status: 'recorded',
                    text: '<untrusted_data source="settings">\nunits: metric\n</untrusted_data>',
                  },
                },
              ],
            },
          ],
        },
      ],
    })
  })
})

// A fresh scripted model per test: it holds a step counter, and a model
// shared across tests would let one test's calls consume another's script.
function freshSuspendingHost() {
  return {
    renderer: jsonRenderer,
    // `approve` has no registered handler and no result queued for the
    // scripted model's second step, so the run suspends on the first call
    // and — once resumed — the scripted model's fallback ("done", no calls)
    // ends the turn.
    adapter: scriptedModel([
      { text: '', toolCalls: [{ id: 'call_approve', name: 'approve', args: {} }] },
    ]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
      tools: [APPROVE],
    },
    secretHashKey: SECRET_HASH_KEY,
  }
}

describe('answering a suspended run', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver, host: freshSuspendingHost() })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  const send = (body: unknown) =>
    postTo(port, `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`, body)
  const suspended = (runId: string) =>
    getFrom(port, `/runs/${runId}/suspended?conversation=${SCOPE.conversationId}&tenant=${TENANT}`)
  const resume = (runId: string, body: unknown) =>
    postTo(
      port,
      `/runs/${runId}/resume?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
      body,
    )

  async function waitForSuspension(runId: string): Promise<{ toolCallId: string; name: string }> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      // Polling the very route the rail would poll, so this waits on exactly
      // what the UI waits on.
      // oxlint-disable-next-line eslint/no-await-in-loop
      const { body } = await suspended(runId)
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
      const call = (body as { call: { toolCallId: string; name: string } | null }).call
      if (call !== null) return call
      // oxlint-disable-next-line eslint/no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('the run never suspended')
  }

  it('reads what a run is waiting on, and answers null once nothing is', async () => {
    const { body } = await send({
      principal: PRINCIPAL,
      text: 'please approve this',
      expectedHeadNodeId: null,
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (body as { runId: string }).runId

    const call = await waitForSuspension(runId)
    expect(call).toMatchObject({ toolCallId: 'call_approve', name: 'approve' })

    const { status, body: resumed } = await resume(runId, {
      principal: PRINCIPAL,
      toolCallId: 'call_approve',
      result: { content: 'approved' },
    })
    expect(status).toBe(200)
    expect(resumed).toMatchObject({ status: 'completed' })

    // The run finished rather than suspending again, so there is nothing left
    // to answer.
    await vi.waitFor(async () => {
      const { body: after } = await suspended(runId)
      expect(after).toEqual({ call: null })
    })
  })

  it('carries the run on after another process took the conversation over', async () => {
    const { body } = await send({
      principal: PRINCIPAL,
      text: 'please approve this',
      expectedHeadNodeId: null,
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (body as { runId: string }).runId
    await waitForSuspension(runId)

    const app = await openConversation(driver, SCOPE, { secretHashKey: SECRET_HASH_KEY })
    await app.close()

    const { status, body: resumed } = await resume(runId, {
      principal: PRINCIPAL,
      toolCallId: 'call_approve',
      result: { content: 'approved' },
    })
    expect(status).toBe(200)
    expect(resumed).toMatchObject({ status: 'completed' })
  })

  it('approves a call that paused in another process', async () => {
    let runs = 0
    const approving = (steps: Parameters<typeof scriptedModel>[0]) => ({
      ...freshSuspendingHost(),
      assembly: { budgetLimit: 100_000 },
      adapter: scriptedModel(steps),
      tools: toolRegistry([
        {
          declaration: {
            name: 'approve',
            description: 'Does the thing a person approved',
            inputSchema: { type: 'object' },
            schemaVersion: '1',
            effectful: false,
          },
          needsApproval: true,
          run: () => {
            runs += 1
            return { content: 'done' }
          },
        },
      ]),
    })
    const here = createDevtoolsServer({ driver, host: approving([{ text: 'hello' }]) })
    const elsewhere = createDevtoolsServer({
      driver,
      host: approving([
        { text: '', toolCalls: [{ id: 'call_approve', name: 'approve', args: {} }] },
      ]),
    })
    const messages = `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`
    try {
      const herePort = addressOf(await here.listen(0)).port
      const elsewherePort = addressOf(await elsewhere.listen(0)).port
      await postTo(herePort, messages, {
        principal: PRINCIPAL,
        text: 'hi',
        expectedHeadNodeId: null,
      })
      const { body } = await postTo(elsewherePort, messages, {
        principal: PRINCIPAL,
        text: 'please approve this',
        expectedHeadNodeId: await settledHead(herePort),
      })
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
      const runId = (body as { runId: string }).runId
      await waitForSuspension(runId)

      const { body: resumed } = await postTo(
        herePort,
        `/runs/${runId}/resume?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
        { principal: PRINCIPAL, toolCallId: 'call_approve', decision: { approved: true } },
      )
      expect(resumed).toMatchObject({ status: 'completed' })
      expect(runs).toBe(1)
    } finally {
      await here.close()
      await elsewhere.close()
    }
  })

  it('refuses a result for a call the run is not waiting on', async () => {
    const { body } = await send({
      principal: PRINCIPAL,
      text: 'please approve this',
      expectedHeadNodeId: null,
    })
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test-only narrowing
    const runId = (body as { runId: string }).runId
    await waitForSuspension(runId)

    const { status, body: resumed } = await resume(runId, {
      principal: PRINCIPAL,
      toolCallId: 'call_does_not_exist',
      result: { content: 'approved' },
    })
    // resumeTurn validates against the log and answers a typed failure — not
    // an HTTP error — because the mismatch is a fact about the run, the same
    // way a stale head is a fact about the conversation.
    expect(status).toBe(200)
    expect(resumed).toMatchObject({ status: 'failed', code: 'wrong-call' })
  })

  it('resume with no host configured answers 501', async () => {
    const bare = createDevtoolsServer({ driver })
    const barePort = addressOf(await bare.listen(0)).port
    try {
      const { status } = await postTo(
        barePort,
        `/runs/run_x/resume?conversation=${SCOPE.conversationId}&tenant=${TENANT}`,
        { principal: PRINCIPAL, toolCallId: 'call_x', result: { content: 'x' } },
      )
      expect(status).toBe(501)
    } finally {
      await bare.close()
    }
  })
})

describe('watching a conversation', () => {
  let driver: SqliteDriver
  let devtools: DevtoolsServer
  let port: number

  const host = {
    renderer: jsonRenderer,
    adapter: scriptedModel([{ text: 'hi there' }]),
    model: 'fake-model',
    modelSettings: MODEL_SETTINGS,
    assembly: {
      budgetLimit: 100_000,
      systemPrompt: { text: 'be terse', version: 'fixture@1' },
    },
    secretHashKey: SECRET_HASH_KEY,
  }

  beforeEach(async () => {
    driver = new SqliteDriver({ path: ':memory:' })
    devtools = createDevtoolsServer({ driver, host })
    port = addressOf(await devtools.listen(0)).port
  })

  afterEach(async () => {
    await devtools.close()
    await driver.close()
  })

  it('says that the conversation grew, without saying what it now holds', async () => {
    const tail = await openTail(port)
    try {
      await postTo(port, `/conversations/${SCOPE.conversationId}/messages?tenant=${TENANT}`, {
        principal: PRINCIPAL,
        text: 'hello',
        expectedHeadNodeId: null,
      })

      await vi.waitFor(() => {
        expect(tail.frames.length).toBeGreaterThan(0)
      })
      // Deliberately empty: what changed is why the reader asks again.
      expect(tail.frames.at(-1)).toBe('event: changed\ndata: {}')
    } finally {
      tail.close()
    }
  })

  it('tells a watcher joining a conversation that already has events to look', async () => {
    await recordTurn(driver, scriptedModel([{ text: 'hi there' }]), 'hello')

    const tail = await openTail(port)
    try {
      // Nothing has happened since this connection opened, and it is told to
      // look anyway. That is what closes the gap between the screen loading and
      // this connection starting: anything that landed in between is picked up.
      await vi.waitFor(() => {
        expect(tail.frames.length).toBeGreaterThan(0)
      })
    } finally {
      tail.close()
    }
  })

  it('answers a watcher on an untouched conversation, rather than leaving it hanging', async () => {
    // Nothing to send yet, so nothing to say — but the connection still has to
    // be answered, or the screen cannot tell a live tail from a stuck request.
    const tail = await openTail(port)
    expect(tail.frames).toHaveLength(0)
    tail.close()
  })

  it('shuts down while a tail is open rather than waiting on it forever', async () => {
    const tail = await openTail(port)

    // The real check is that these two resolve at all. `server.close()` waits
    // for every open response, and a tail is a response that never ends by
    // itself, so a shutdown that does not end it first never finishes.
    await devtools.close()
    await tail.done

    // And the port is genuinely shut, not merely reported shut.
    await expect(getFrom(port, '/tenants')).rejects.toThrow(/fetch failed/)
  })
})
