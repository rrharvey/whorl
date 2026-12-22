/**
 * The server: the Whorl routes under `/whorl`, the page that talks to
 * them, and the two projections that turn the log into cost and audit rows.
 */

import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentRunOptions, type ModelProvider } from '@rharvey/whorl'
import { createAuditProjection } from '@rharvey/whorl/audit'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
import { conversationId, tenantId } from '@rharvey/whorl/events'
import { createHttpHost, startedByCaller, type IdentityResolver } from '@rharvey/whorl/http'
import { StreamHub, type ConversationScope } from '@rharvey/whorl/log'
import { createMetricsProjection } from '@rharvey/whorl/metrics'
import { agent } from './agent.js'
import type { Storage } from './storage.js'

/** What {@link startServer} needs. `main.ts` reads each from the environment. */
export interface ServerOptions {
  readonly storage: Storage
  readonly provider: ModelProvider
  readonly secretHashKey: SecretHashKey
  readonly identity: IdentityResolver
  /** 0 picks a free port. */
  readonly port: number
  /** How long a conversation goes without a request before the projections let go of it. */
  readonly idleMs?: number
}

/** A running server. */
export interface RunningServer {
  readonly url: string
  close(): Promise<void>
}

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url))
const PAGE_SCRIPT = fileURLToPath(new URL('./page/app.js', import.meta.url))
// The built files of `@rharvey/whorl`. The browser entry and every module it
// loads are plain ES modules with relative imports, so the page loads them
// straight from here.
const WHORL_DIST = fileURLToPath(new URL('../', import.meta.resolve('@rharvey/whorl/browser')))

const ROUTE_CONVERSATION = /^\/whorl\/conversations\/([^/]+)\//

/** Starts the server and resolves once it is listening. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { driver } = options.storage
  const hub = new StreamHub(driver)
  const metrics = createMetricsProjection({ driver, hub, store: options.storage.metrics })
  const audit = createAuditProjection({ driver, hub, store: options.storage.audit })
  const following = followWhileActive([metrics, audit], options.idleMs ?? 10 * 60_000)

  const host = createHttpHost({
    ...agentRunOptions(agent, options.provider),
    driver,
    secretHashKey: options.secretHashKey,
    identity: followingIdentity(options.identity, (scope) => following.touch(scope)),
    // Every demo user shares one tenant. Without this, each of them could read
    // and change the others' conversations.
    // REPLACE it with your own check if your users share conversations.
    canAccess: startedByCaller,
    basePath: '/whorl',
  })

  const server = createServer((request, response) => {
    if (request.url?.startsWith('/whorl/') === true) {
      host.requestListener(request, response)
      return
    }
    serveStatic(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(options.port, resolve))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : options.port

  return {
    url: `http://localhost:${port}`,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await host.close()
      await following.stop()
      await driver.close()
    },
  }
}

/**
 * Wraps a resolver so every request to a conversation keeps the projections
 * following it. The tenant comes from the resolver, so a caller cannot make
 * the projections read another tenant's conversation.
 */
function followingIdentity(
  inner: IdentityResolver,
  touch: (scope: ConversationScope) => void,
): IdentityResolver {
  return async (request) => {
    const resolved = await inner(request)
    const id = ROUTE_CONVERSATION.exec(request.url.pathname)?.[1]
    if (id !== undefined) {
      touch({
        tenantId: tenantId(resolved.tenantId),
        conversationId: conversationId(decodeURIComponent(id)),
      })
    }
    return resolved
  }
}

interface Follower {
  followConversation(scope: ConversationScope): Promise<void>
  unfollowConversation(scope: ConversationScope): Promise<void>
  stop(): Promise<void>
}

/**
 * Follows a conversation from its first request until it has been quiet for
 * `idleMs`, then lets go. Each projection keeps a loop and subscriptions for
 * every conversation it follows, so a server that never let go would grow
 * with every conversation it ever served. Letting go loses nothing: the saved
 * checkpoint is where the next follow starts.
 */
function report(error: unknown): void {
  console.error('a projection could not follow:', error)
}

function followWhileActive(followers: readonly Follower[], idleMs: number) {
  const timers = new Map<string, NodeJS.Timeout>()
  return {
    touch(scope: ConversationScope): void {
      const key = `${scope.tenantId}/${scope.conversationId}`
      const timer = timers.get(key)
      if (timer === undefined) {
        for (const follower of followers) follower.followConversation(scope).catch(report)
      } else {
        clearTimeout(timer)
      }
      const next = setTimeout(() => {
        timers.delete(key)
        for (const follower of followers) follower.unfollowConversation(scope).catch(report)
      }, idleMs)
      next.unref()
      timers.set(key, next)
    },
    async stop(): Promise<void> {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      await Promise.all(followers.map((follower) => follower.stop()))
    },
  }
}

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
}

/** The page, its script, and the Whorl modules the script imports. Nothing else. */
async function serveStatic(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  let file: string | undefined
  if (path === '/') file = join(PUBLIC_DIR, 'index.html')
  else if (path === '/app.js') file = PAGE_SCRIPT
  else if (path.startsWith('/lib/') && path.endsWith('.js')) {
    const inside = normalize(join(WHORL_DIST, path.slice('/lib/'.length)))
    if (inside.startsWith(WHORL_DIST.endsWith(sep) ? WHORL_DIST : WHORL_DIST + sep)) file = inside
  }
  if (file === undefined) {
    response.writeHead(404).end()
    return
  }
  try {
    const body = await readFile(file)
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    response.end(body)
  } catch {
    response.writeHead(404).end()
  }
}
