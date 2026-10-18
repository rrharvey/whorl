/**
 * Runs a Web-standard `(Request) => Promise<Response>` handler as a Node
 * `RequestListener`.
 *
 * The routes are written once, against `Request` and `Response`. This file is
 * the only place that knows about `node:http`. It copies the Node request into
 * a `Request`, and copies the `Response` back out, streaming its body chunk by
 * chunk so a server-sent event reaches the client as soon as the handler
 * writes it.
 */

import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http'

/** Copies Node's header object into a Web `Headers`, keeping repeated headers as repeats. */
function toHeaders(req: IncomingMessage): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const one of value) headers.append(name, one)
    else headers.set(name, value)
  }
  return headers
}

/**
 * The request's full URL. Node hands over only the path, so the origin comes
 * from the `Host` header. A `Host` that does not parse falls back to
 * `localhost`, because the routes read only the path and query.
 */
function toUrl(req: IncomingMessage): URL {
  const path = req.url ?? '/'
  const encrypted = 'encrypted' in req.socket && req.socket.encrypted === true
  const protocol = encrypted ? 'https' : 'http'
  try {
    return new URL(path, `${protocol}://${req.headers.host ?? 'localhost'}`)
  } catch {
    return new URL(path, `${protocol}://localhost`)
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- no encoding is set, so this yields Buffer chunks, never strings
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

async function toRequest(req: IncomingMessage, signal: AbortSignal): Promise<Request> {
  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD'
  return new Request(toUrl(req), {
    method,
    headers: toHeaders(req),
    signal,
    ...(hasBody ? { body: await readBody(req) } : {}),
  })
}

async function writeResponse(response: Response, res: ServerResponse): Promise<void> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    headers[name] = value
  })
  res.writeHead(response.status, headers)
  const body = response.body
  if (body === null) {
    res.end()
    return
  }
  // Node holds the status line back until the first body write. An event
  // stream may wait a while for its first event, and the client should learn
  // the stream is open before then.
  if (response.headers.get('content-type') === 'text/event-stream') res.flushHeaders()

  const reader = body.getReader()
  // The client went away. Cancelling the reader is what tells the handler to
  // stop writing, through the body's own cancel.
  res.on('close', () => {
    void reader.cancel().catch(() => undefined)
  })
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- copying one body, one chunk at a time
    const { value, done } = await reader.read()
    if (done) break
    res.write(value)
  }
  res.end()
}

export function toRequestListener(
  handler: (request: Request) => Promise<Response>,
): RequestListener {
  return (req, res) => {
    // Aborts the `Request`'s signal when the client disconnects before the
    // response is done, the same signal a fetch server gives its handler.
    const disconnect = new AbortController()
    res.on('close', () => {
      if (!res.writableFinished) disconnect.abort()
    })
    void (async () => {
      const request = await toRequest(req, disconnect.signal)
      await writeResponse(await handler(request), res)
    })().catch((error: unknown) => {
      // The handler answers every failure itself, so this is a failure in the
      // copying: a body that broke mid-read, or a socket that went away.
      console.error('request failed', error)
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'internal error' }))
      } else {
        res.end()
      }
    })
  }
}
