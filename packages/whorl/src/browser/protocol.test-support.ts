/**
 * A real host on a loopback port, and a raw reader for its event stream.
 *
 * The protocol tests use this to record what the reference host actually
 * sends, byte for byte, so the JSON Schema is checked against real output
 * and never against a hand-written guess of it.
 *
 * Identity is host behavior, not protocol. This host reads it from two
 * headers through its identity resolver, and refuses a request without them
 * with a 401. Only `IDENTITY_HEADERS` and `headerIdentity` know that.
 */

import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { CLIENT_PROTOCOL_HEADER, CLIENT_PROTOCOL_VERSION } from '../client/index.js'
import type { ToolCall } from '../conversation/index.js'
import {
  createHttpHost,
  IdentityRejectedError,
  type HttpHost,
  type HttpHostOptions,
  type IdentityResolver,
} from '../http/index.js'
import type { StorageDriver } from '../log/index.js'
import {
  inlineText,
  type ModelAdapter,
  type ModelResponse,
  type ProviderRequest,
  type RenderInput,
  type Renderer,
} from '../run/index.js'
import { ModelStreamError } from '../run/model.js'
import { SqliteDriver } from '../sqlite/index.js'

export const TENANT = 't1'
export const PRINCIPAL = 'usr_1'

/** The headers every request in these tests sends to prove who it is. */
export const IDENTITY_HEADERS: Readonly<Record<string, string>> = {
  'x-test-tenant': TENANT,
  'x-test-principal': PRINCIPAL,
}

/** The protocol version header every client sends on every request. */
export const PROTOCOL_HEADERS: Readonly<Record<string, string>> = {
  [CLIENT_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL_VERSION),
}

/** Everything a request in these tests sends besides its body. */
const REQUEST_HEADERS = { ...PROTOCOL_HEADERS, ...IDENTITY_HEADERS }

/** Reads the two test headers, and refuses a request that lacks either. */
const headerIdentity: IdentityResolver = ({ headers }) => {
  const tenantId = headers.get('x-test-tenant')
  const principal = headers.get('x-test-principal')
  if (tenantId === null || principal === null) throw new IdentityRejectedError(401)
  return { tenantId, principal }
}

const SECRET_HASH_KEY = { id: 'k1', key: new Uint8Array(32).fill(7) }
const NOW = 1_770_000_000_000

const jsonRenderer: Renderer = {
  providerId: 'fake',
  version: 'fake/json@1',
  render(input: RenderInput): ProviderRequest {
    const body = new TextEncoder().encode(
      JSON.stringify({ model: input.model, blocks: input.blocks.length }),
    )
    return {
      providerId: 'fake',
      model: input.model,
      rendererVersion: this.version,
      body,
      modelSettings: input.modelSettings,
    }
  },
}

/** One model step: the text it streams, piece by piece, and what it ends in. */
export interface ScriptStep {
  readonly deltas?: readonly string[]
  readonly toolCalls?: readonly ToolCall[]
  /** Fails the response after the deltas, keeping what streamed as partial output. */
  readonly fail?: { readonly code: string; readonly message: string }
  /** Streams the deltas, then waits until the run is cancelled. */
  readonly hang?: boolean
  /** Streams the deltas, then waits this long before answering. */
  readonly waitMs?: number
}

/** A model that plays `steps` in order, one per request, and repeats the last. */
export function scriptedAdapter(steps: readonly ScriptStep[]): ModelAdapter {
  let step = 0
  return {
    providerId: 'fake',
    send(_request, options): Promise<ModelResponse> {
      const current = steps[Math.min(step, steps.length - 1)] ?? {}
      step += 1
      const deltas = current.deltas ?? []
      for (const text of deltas) options.onDelta?.({ kind: 'output', text })
      const text = deltas.join('')
      const parts = text.length === 0 ? [] : [inlineText(text, ['model-output'])]
      const partial = { parts, deltaCount: deltas.length }
      if (current.fail !== undefined) {
        return Promise.reject(
          new ModelStreamError(current.fail.code, current.fail.message, partial, {
            retriable: false,
          }),
        )
      }
      if (current.hang === true) {
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            'abort',
            () => {
              reject(new ModelStreamError('cancelled', 'aborted', partial, { retriable: false }))
            },
            { once: true },
          )
        })
      }
      const response: ModelResponse = {
        parts,
        deltaCount: deltas.length,
        ...(current.toolCalls === undefined ? {} : { toolCalls: current.toolCalls }),
        stopReason: current.toolCalls === undefined ? 'end' : 'tool-use',
        usage: { normalized: { inputTokens: 10, outputTokens: 5 }, provider: { raw: true } },
      }
      if (current.waitMs === undefined) return Promise.resolve(response)
      return new Promise((resolve) => setTimeout(() => resolve(response), current.waitMs))
    },
  }
}

export interface RunningHost {
  readonly baseUrl: string
  close(): Promise<void>
}

export async function startHost(over: Partial<HttpHostOptions> = {}): Promise<RunningHost> {
  const driver: StorageDriver = new SqliteDriver({ path: ':memory:' })
  const host: HttpHost = createHttpHost({
    driver,
    identity: headerIdentity,
    secretHashKey: SECRET_HASH_KEY,
    renderer: jsonRenderer,
    adapter: scriptedAdapter([{ deltas: ['hi ', 'there'] }]),
    model: 'fake-1',
    modelSettings: { maxOutputTokens: 64 },
    assembly: { budgetLimit: 100_000 },
    now: () => NOW,
    pollIntervalMs: 15,
    ...over,
  })
  const server: Server = createServer(host.requestListener)
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections()
      await host.close()
      await driver.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export interface PostResult {
  readonly status: number
  readonly body: unknown
  readonly headers: Headers
}

/** A POST, with the identity headers. */
export async function post(
  baseUrl: string,
  path: string,
  body: Record<string, unknown> = {},
): Promise<PostResult> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...REQUEST_HEADERS },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  return {
    status: res.status,
    body: text.length === 0 ? undefined : JSON.parse(text),
    headers: res.headers,
  }
}

/** A GET, with the identity headers. */
export async function get(
  baseUrl: string,
  path: string,
  query: Record<string, string> = {},
): Promise<PostResult> {
  const params = new URLSearchParams(query)
  const res = await fetch(`${baseUrl}${path}?${params.toString()}`, { headers: REQUEST_HEADERS })
  const text = await res.text()
  return {
    status: res.status,
    body: text.length === 0 ? undefined : JSON.parse(text),
    headers: res.headers,
  }
}

/** The protocol's own stream parameters. */
export interface StreamQuery {
  readonly runId?: string
  readonly sinceConversationSeq?: number
  readonly sinceRunSeq?: number
}

function streamUrl(baseUrl: string, conversationId: string, query: StreamQuery): string {
  const params = new URLSearchParams()
  if (query.runId !== undefined) params.set('runId', query.runId)
  if (query.sinceConversationSeq !== undefined) {
    params.set('sinceConversationSeq', String(query.sinceConversationSeq))
  }
  if (query.sinceRunSeq !== undefined) params.set('sinceRunSeq', String(query.sinceRunSeq))
  return `${baseUrl}/conversations/${conversationId}/stream?${params.toString()}`
}

/** One open stream connection, collecting raw frames as they arrive. */
export interface RawStream {
  /** Each frame's text, without the blank line that ends it. */
  readonly frames: readonly string[]
  /** The response headers, read once the connection opened. */
  readonly headers: Headers
  /** Resolves once `check` holds over the frames so far. Rejects after `timeoutMs`. */
  waitFor(check: (frames: readonly string[]) => boolean, timeoutMs?: number): Promise<void>
  close(): void
}

export async function openStream(
  baseUrl: string,
  conversationId: string,
  query: StreamQuery = {},
): Promise<RawStream> {
  const controller = new AbortController()
  const res = await fetch(streamUrl(baseUrl, conversationId, query), {
    signal: controller.signal,
    headers: REQUEST_HEADERS,
  })
  const body = res.body
  if (body === null) throw new Error('stream response had no body')
  const frames: string[] = []
  const reader = body.getReader()
  const decoder = new TextDecoder()
  void (async () => {
    let buffer = ''
    try {
      for (;;) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one live stream, one chunk at a time
        const { value, done } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          frames.push(buffer.slice(0, boundary))
          buffer = buffer.slice(boundary + 2)
          boundary = buffer.indexOf('\n\n')
        }
      }
    } catch {
      // Aborted by `close`, which is the only way these streams end in a test.
    }
  })()

  return {
    frames,
    headers: res.headers,
    async waitFor(check, timeoutMs = 5000) {
      const deadline = Date.now() + timeoutMs
      while (!check(frames)) {
        if (Date.now() > deadline) {
          throw new Error(`timed out waiting on the stream; frames so far:\n${frames.join('\n\n')}`)
        }
        // oxlint-disable-next-line eslint/no-await-in-loop -- polling by design
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    },
    close() {
      controller.abort()
    },
  }
}

/** True once some frame names `type` on its `event:` line. */
export function hasEvent(frames: readonly string[], type: string): boolean {
  return frames.some((frame) => frame.split('\n').includes(`event: ${type}`))
}

/**
 * A host from the future, or the past: it answers every request with the 406
 * a host gives for a protocol version it cannot speak, and lists `supported`
 * as the versions it can. `requests` records each request's headers.
 */
export async function startRefusingHost(supported: readonly number[]): Promise<{
  readonly baseUrl: string
  readonly requests: readonly IncomingHttpHeaders[]
  close(): Promise<void>
}> {
  const requests: IncomingHttpHeaders[] = []
  const server = createServer((req, res) => {
    requests.push(req.headers)
    res.writeHead(406, {
      'content-type': 'application/json',
      [CLIENT_PROTOCOL_HEADER]: String(Math.max(...supported)),
    })
    res.end(JSON.stringify({ error: 'unsupported-protocol', supported }))
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a network address')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => {
      server.closeAllConnections()
      return new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
