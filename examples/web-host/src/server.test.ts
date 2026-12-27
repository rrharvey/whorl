import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AccessDeniedError,
  createConversationClient,
  listConversations,
  type ClientState,
} from '@rharvey/whorl/browser'
import { createDevtoolsServer, openDriver } from '@rharvey/whorl-devtools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scripted } from './agent.js'
import { placeholderIdentity } from './identity.js'
import { startServer, type RunningServer } from './server.js'
import { openStorage } from './storage.js'

let dir: string
let server: RunningServer

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'whorl-web-host-'))
  const storage = await openStorage({ postgresUrl: undefined, sqlitePath: join(dir, 'log.db') })
  server = await startServer({
    storage,
    provider: scripted,
    secretHashKey: { id: 'test', key: new Uint8Array(32).fill(7) },
    identity: placeholderIdentity,
    port: 0,
  })
})

afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

function until(
  client: ReturnType<typeof createConversationClient>,
  done: (state: ClientState) => boolean,
): Promise<ClientState> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), 10_000)
    const check = (state: ClientState) => {
      if (!done(state)) return
      clearTimeout(timer)
      stop()
      resolve(state)
    }
    const stop = client.subscribe(check)
    check(client.getState())
  })
}

describe('the web host example', () => {
  it('answers a message from the browser client', async () => {
    const client = createConversationClient({
      baseUrl: `${server.url}/whorl`,
      conversationId: 'conv_test',
      headers: { authorization: 'Bearer ada' },
    })
    try {
      await until(client, (state) => state.connectionStatus === 'live')
      await client.sendMessage('buy oat milk')
      const state = await until(
        client,
        (each) => each.messages.filter((message) => message.role === 'assistant').length >= 2,
      )
      expect(state.messages.map((message) => message.role)).toContain('user')
    } finally {
      client.close()
    }
  })

  it('lists a conversation for the person who started it, and keeps others out', async () => {
    const as = (name: string) => ({
      baseUrl: `${server.url}/whorl`,
      headers: { authorization: `Bearer ${name}` },
    })
    const ada = createConversationClient({ ...as('ada'), conversationId: 'conv_test' })
    try {
      await until(ada, (state) => state.connectionStatus === 'live')
      await ada.sendMessage('buy oat milk')
      await until(ada, (state) => state.activeRun?.finished === true)
    } finally {
      ada.close()
    }

    expect((await listConversations(as('ada'))).conversations).toMatchObject([
      { conversationId: 'conv_test', preview: 'buy oat milk' },
    ])
    expect((await listConversations(as('sam'))).conversations).toStrictEqual([])

    const sam = createConversationClient({ ...as('sam'), conversationId: 'conv_test' })
    try {
      const state = await until(sam, (each) => each.accessDenied !== undefined)
      expect(state.messages).toStrictEqual([])
      await expect(sam.sendMessage('hello')).rejects.toBeInstanceOf(AccessDeniedError)
    } finally {
      sam.close()
    }
  })

  it('refuses a caller with no name', async () => {
    const response = await fetch(`${server.url}/whorl/runs/run_1`, {
      headers: { 'whorl-protocol': '1' },
    })
    expect(response.status).toBe(401)
  })

  it('serves the page and the browser modules, and nothing outside them', async () => {
    expect((await fetch(`${server.url}/`)).status).toBe(200)
    const lib = await fetch(`${server.url}/lib/browser/index.js`)
    expect(lib.status).toBe(200)
    expect(lib.headers.get('content-type')).toContain('javascript')
    expect((await fetch(`${server.url}/lib/../../package.json`)).status).toBe(404)
    expect((await fetch(`${server.url}/lib/%2e%2e/%2e%2e/package.json`)).status).toBe(404)
  })
})

describe('the dev tools beside the server', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('shows a conversation held on the page, and can rebuild what the model was sent', async () => {
    vi.stubEnv('WHORL_SECRET_HASH_KEY', '07'.repeat(32))
    vi.stubEnv('WHORL_POSTGRES_URL', '')
    const { default: config } = await import('./devtools-config.js')
    // A second connection to the server's file, as `whorl-dev` has.
    const driver = openDriver({ path: join(dir, 'log.db') })
    const devtools = createDevtoolsServer({ driver, host: config.hostOptions })
    const listening = await devtools.listen(0)
    const address = listening.address()
    if (typeof address !== 'object' || address === null) throw new Error('expected a port')
    const read = async (path: string): Promise<unknown> => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`)
      expect(response.status).toBe(200)
      return response.json()
    }

    const client = createConversationClient({
      baseUrl: `${server.url}/whorl`,
      conversationId: 'conv_test',
      headers: { authorization: 'Bearer ada' },
    })
    try {
      await until(client, (state) => state.connectionStatus === 'live')
      await client.sendMessage('buy oat milk')
      const state = await until(client, (each) => each.activeRun?.finished === true)

      expect(await read('/conversations?tenant=demo')).toMatchObject({
        conversations: [{ conversationId: 'conv_test', preview: 'buy oat milk' }],
      })
      expect(
        await read(`/runs/${state.activeRun?.runId}/verify?tenant=demo&conversation=conv_test`),
      ).toMatchObject({ status: 'clean' })
    } finally {
      client.close()
      await devtools.close()
      await driver.close()
    }
  })

  it('refuses to open an empty file when the server uses Postgres', async () => {
    vi.stubEnv('WHORL_POSTGRES_URL', 'postgres://localhost/notes')
    await expect(import('./devtools-config.js')).rejects.toThrow('whorl-dev reads SQLite')
  })
})
