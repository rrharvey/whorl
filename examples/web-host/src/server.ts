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
import { createHttpHost, startedByCaller, type IdentityResolver } from '@rharvey/whorl/http'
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
  /** How often the host lets go of conversations nobody is writing to. */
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

/** Starts the server and resolves once it is listening. */
export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const { driver } = options.storage
  const host = createHttpHost({
    ...agentRunOptions(agent, options.provider),
    driver,
    secretHashKey: options.secretHashKey,
    identity: options.identity,
    projections: (log) => [
      createMetricsProjection({ ...log, store: options.storage.metrics, onError: report }),
      createAuditProjection({ ...log, store: options.storage.audit, onError: report }),
    ],
    // A conversation nobody writes to for this long gives up its writer, and the
    // projections let go of it. The next message picks both up again.
    idleWriterSweepMs: options.idleMs ?? 10 * 60_000,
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
      await driver.close()
    },
  }
}

function report(error: unknown): void {
  console.error('a projection stopped:', error)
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
