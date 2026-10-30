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

/**
 * The Node request body as a Web stream that reads only when the handler asks.
 * Nothing is read before then, so the identity resolver and any refusal run
 * before a byte of the body arrives, and the handler's own size cap decides
 * how much of it is ever held in memory.
 *
 * `unread` reports whether the handler stopped before the body's end. The
 * listener then closes the connection after answering, because the next
 * request on a kept-alive socket would start in the middle of this body.
 */
function toBodyStream(req: IncomingMessage): {
  readonly stream: ReadableStream<Uint8Array>
  readonly unread: () => boolean
} {
  let ended = false
  // Set once the handler cancels. The controller throws on a close or an
  // enqueue after that, so the listeners below go quiet instead.
  let cancelled = false
  req.pause()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      req.on('data', (chunk: Buffer) => {
        if (cancelled) return
        controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        // Hold the socket until the handler asks for more, so a large body
        // waits in the kernel and never piles up here.
        if ((controller.desiredSize ?? 0) <= 0) req.pause()
      })
      req.on('end', () => {
        ended = true
        if (!cancelled) controller.close()
      })
      req.on('error', (error) => controller.error(error))
      // A client that hangs up mid-body never sends the end. Without this, a
      // handler reading the body would wait forever.
      req.on('close', () => {
        if (!ended && !cancelled)
          controller.error(new Error('the client closed the request before its body ended'))
      })
    },
    pull() {
      req.resume()
    },
    cancel() {
      cancelled = true
      req.pause()
    },
  })
  return { stream, unread: () => !ended }
}

function toRequest(
  req: IncomingMessage,
  signal: AbortSignal,
): { readonly request: Request; readonly unread: () => boolean } {
  const method = req.method ?? 'GET'
  const url = toUrl(req)
  const headers = toHeaders(req)
  if (method === 'GET' || method === 'HEAD') {
    return { request: new Request(url, { method, headers, signal }), unread: () => false }
  }
  const body = toBodyStream(req)
  return {
    // `duplex: 'half'` is how a `Request` takes a streamed body: the request
    // is sent in full before the response starts.
    request: new Request(url, { method, headers, signal, body: body.stream, duplex: 'half' }),
    unread: body.unread,
  }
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
      const { request, unread } = toRequest(req, disconnect.signal)
      const response = await handler(request)
      // The handler answered without reading the whole body, such as a 401
      // or a 413. Closing the connection after the answer drops the rest of
      // the body instead of reading it all just to throw it away.
      if (unread()) res.shouldKeepAlive = false
      await writeResponse(response, res)
    })().catch((error: unknown) => {
      // The handler answers every failure itself, so this is a failure in the
      // copying: a response body that broke mid-read, or a socket that went away.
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
