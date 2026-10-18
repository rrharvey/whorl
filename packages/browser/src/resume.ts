/**
 * Reading the event stream's frames, and remembering where to resume it.
 *
 * Pure, with no network in it, so the protocol fixtures can run this exact
 * code over recorded frames. `transport.ts` is the only caller in the shipped
 * client.
 *
 * The resume position is one number per stream: the highest `seq` seen on the
 * conversation stream, and the highest seen on the watched run's stream. Both
 * are read off each event's own `seq` field. The SSE `id:` line carries the
 * same number, and this file ignores it, because the line does not say which
 * stream the number belongs to. A client would have to read `data.runId` to
 * know which position to move anyway.
 */

import type { ClientEvent } from '@rrharvey/whorl-client'

/**
 * How many recent event ids to remember for duplicate filtering. The resume
 * positions already stop the server replaying old durable events, so this
 * only has to absorb the small overlap around a reconnect. Remembering every
 * id forever would grow without bound on a long-lived page.
 */
export const SEEN_ID_LIMIT = 1024

/** The frame the server sends once a connection has replayed everything it missed. */
export const CAUGHT_UP = 'caught-up'

export interface ParsedFrame {
  /** The `event:` line. `message` when the frame has none, as in the SSE standard. */
  readonly event: string
  readonly data: unknown
}

/**
 * Parses one frame: the text between two blank lines. Returns `undefined` for
 * a frame with no `data:` line, or whose data is not JSON.
 */
export function parseSseFrame(raw: string): ParsedFrame | undefined {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of raw.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice('event: '.length)
    else if (line.startsWith('data: ')) dataLines.push(line.slice('data: '.length))
  }
  if (dataLines.length === 0) return undefined
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) }
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Only the fields this file needs to trust before handing an event to a caller. */
function isClientEventShaped(value: unknown): value is ClientEvent {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['type'] === 'string' &&
    (value['durability'] === 'durable' || value['durability'] === 'transient') &&
    typeof value['conversationId'] === 'string'
  )
}

/** What one frame means to the client. */
export type FrameOutcome =
  | { readonly kind: 'caught-up' }
  | { readonly kind: 'event'; readonly event: ClientEvent }
  /** Unreadable, not shaped like an event, or an id already delivered. */
  | { readonly kind: 'skipped' }

/** The two saved positions, and the run they belong to. Zero means nothing seen yet. */
export interface ResumePosition {
  readonly conversationSeq: number
  readonly runSeq: number
  readonly runId: string | undefined
}

/** The stream request's own parameters, without whatever identity the host asks for. */
export interface StreamQuery {
  readonly runId?: string
  readonly sinceConversationSeq?: number
  readonly sinceRunSeq?: number
}

export interface ResumeState {
  /** Reads one raw frame, drops a duplicate, and moves the matching position. */
  accept(raw: string): FrameOutcome
  /**
   * Starts watching a different run, or none. Resets the run position, because
   * a new run's stream numbers from 1. Keeps the conversation position.
   * Returns false when `runId` is the run already watched.
   */
  watchRun(runId: string | undefined): boolean
  /** What the next connection asks for. A position of zero is left out. */
  query(): StreamQuery
  position(): ResumePosition
}

export function createResumeState(): ResumeState {
  let watchedRunId: string | undefined
  let conversationSeq = 0
  let runSeq = 0
  const seen = new Set<string>()

  return {
    accept(raw) {
      const frame = parseSseFrame(raw)
      if (frame === undefined) return { kind: 'skipped' }
      if (frame.event === CAUGHT_UP) return { kind: 'caught-up' }
      const data = frame.data
      if (!isClientEventShaped(data)) return { kind: 'skipped' }
      if (seen.has(data.id)) return { kind: 'skipped' }
      seen.add(data.id)
      if (seen.size > SEEN_ID_LIMIT) {
        // A Set iterates in insertion order, so the first entry is the oldest.
        const oldest = seen.values().next().value
        if (oldest !== undefined) seen.delete(oldest)
      }
      if (data.seq !== undefined) {
        if (data.runId === undefined) conversationSeq = Math.max(conversationSeq, data.seq)
        else if (data.runId === watchedRunId) runSeq = Math.max(runSeq, data.seq)
      }
      return { kind: 'event', event: data }
    },

    watchRun(runId) {
      if (runId === watchedRunId) return false
      watchedRunId = runId
      runSeq = 0
      return true
    },

    query() {
      return {
        ...(watchedRunId === undefined ? {} : { runId: watchedRunId }),
        ...(conversationSeq > 0 ? { sinceConversationSeq: conversationSeq } : {}),
        ...(watchedRunId !== undefined && runSeq > 0 ? { sinceRunSeq: runSeq } : {}),
      }
    },

    position() {
      return { conversationSeq, runSeq, runId: watchedRunId }
    },
  }
}
