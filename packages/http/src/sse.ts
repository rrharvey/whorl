/**
 * Writing server-sent events. Nothing here decides what to send — `host.ts`
 * does that; this is just the wire format.
 */

import type { ServerResponse } from 'node:http'

export function startSse(res: ServerResponse, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    ...extraHeaders,
  })
}

export interface SseFrame {
  readonly event?: string
  /** The durable `seq` this event carries, when it has one. Not the resume contract — see `host.ts`. */
  readonly id?: number
  readonly data: unknown
}

export function writeSseEvent(res: ServerResponse, frame: SseFrame): void {
  let out = ''
  if (frame.event !== undefined) out += `event: ${frame.event}\n`
  if (frame.id !== undefined) out += `id: ${frame.id}\n`
  out += `data: ${JSON.stringify(frame.data)}\n\n`
  res.write(out)
}
