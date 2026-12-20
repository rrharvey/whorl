/**
 * Writing server-sent events. Nothing here decides what to send — `watch.ts`
 * and `server.ts` do that; this is just the wire format.
 *
 * A near-copy of `packages/whorl/src/http/sse.ts`, which does not export it. Twenty
 * lines duplicated is the cheaper of the two prices: the alternative is the
 * dev tools depending on the application host they exist to look at. The two
 * servers stay apart on purpose: they serve different readers at different
 * levels of trust.
 */

import type { ServerResponse } from 'node:http'

export function startSse(res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  })
  // `writeHead` only decides what the head will say; nothing goes out until
  // something is written. A conversation nobody is touching writes nothing for
  // minutes, and until then the reader would still be waiting to be answered —
  // unable to tell a working connection from a hung one.
  res.flushHeaders()
}

export interface SseFrame {
  readonly event?: string
  readonly data: unknown
}

export function writeSseEvent(res: ServerResponse, frame: SseFrame): void {
  let out = ''
  if (frame.event !== undefined) out += `event: ${frame.event}\n`
  out += `data: ${JSON.stringify(frame.data)}\n\n`
  res.write(out)
}
