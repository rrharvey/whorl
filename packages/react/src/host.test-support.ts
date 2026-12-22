/**
 * A real Whorl host on a loopback port, for the hooks' tests. The model is
 * scripted, so nothing here needs an API key.
 */

import { createServer, type Server } from 'node:http'
import {
  agentRunOptions,
  defineAgent,
  type AgentDefinition,
  type ModelProvider,
} from '@rharvey/whorl'
import { createHttpHost, IdentityRejectedError, type HttpHost } from '@rharvey/whorl/http'
import { MemoryDriver } from '@rharvey/whorl/memory'

const hosts: TestHost[] = []

export interface TestHost {
  readonly baseUrl: string
  /** The conversation id of every stream request so far. */
  readonly streams: string[]
  /** The streams open right now. */
  readonly open: Set<string>
  /** The `authorization` header of every message sent. */
  readonly senders: (string | undefined)[]
  /** The query string of every request for the conversation list. */
  readonly lists: string[]
  /** Cuts every connection, as a network drop would. */
  drop(): void
  close(): Promise<void>
}

export const notes = (tools: AgentDefinition['tools'] = []): AgentDefinition =>
  defineAgent({ model: 'scripted-1', systemPrompt: 'Take notes.', tools })

export async function startHost(provider: ModelProvider, agent = notes()): Promise<TestHost> {
  const driver = new MemoryDriver()
  const host: HttpHost = createHttpHost({
    ...agentRunOptions(agent, provider),
    driver,
    secretHashKey: { id: 'test', key: new Uint8Array(32).fill(7) },
    identity: ({ headers }) => {
      const name = headers.get('authorization')
      if (name === null) throw new IdentityRejectedError(401)
      return { tenantId: 't1', principal: 'usr_1' }
    },
  })
  const streams: string[] = []
  const open = new Set<string>()
  const senders: (string | undefined)[] = []
  const lists: string[] = []
  const server: Server = createServer((request, response) => {
    const stream = /^\/conversations\/([^/]+)\/stream/.exec(request.url ?? '')?.[1]
    if (stream !== undefined) {
      const key = `${stream}#${streams.length}`
      streams.push(stream)
      open.add(key)
      response.on('close', () => open.delete(key))
    }
    if (request.url?.endsWith('/messages') === true) senders.push(request.headers.authorization)
    const list = /^\/conversations(?:\?(.*))?$/.exec(request.url ?? '')
    if (list !== null) lists.push(list[1] ?? '')
    host.requestListener(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  const started: TestHost = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    streams,
    open,
    senders,
    lists,
    drop: () => server.closeAllConnections(),
    async close() {
      server.closeAllConnections()
      await host.close()
      await driver.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
  hosts.push(started)
  return started
}

/** Closes every host a test started. */
export async function closeHosts(): Promise<void> {
  await Promise.all(hosts.splice(0).map((host) => host.close()))
}
