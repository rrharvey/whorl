/**
 * The server-sent events wire format. Nothing here decides what to send.
 * `host.ts` does that, and this file only spells each frame.
 */

export const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
} as const

export interface SseFrame {
  readonly event?: string
  /** The durable `seq` this event carries, when it has one. Not the resume contract — see `host.ts`. */
  readonly id?: number
  readonly data: unknown
}

export function formatSseFrame(frame: SseFrame): string {
  let out = ''
  if (frame.event !== undefined) out += `event: ${frame.event}\n`
  if (frame.id !== undefined) out += `id: ${frame.id}\n`
  out += `data: ${JSON.stringify(frame.data)}\n\n`
  return out
}
