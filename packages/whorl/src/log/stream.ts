/**
 * What a stream is, and how a driver names one.
 *
 * There is one stream per run and one per conversation, matching the two kinds
 * of event: conversation-scoped and run-scoped. Each stream has its own
 * sequence space and its own writer epoch, so a barrier in one stream never
 * waits on another.
 */

import type { ConversationId, RunId, TenantId } from '../events/index.js'

/**
 * Run-scoped events already carry `conversationId`, so a run's stream is named
 * by both together. That is not tidiness. It lets a driver keep a
 * conversation's streams near each other.
 *
 * `tenantId` is here so a driver can route a tenant to its own database or disk
 * without decoding records first. The envelope makes it required on every
 * event, so tenancy was day-one. Adding it to the key later would change the
 * interface and break every driver written before then.
 *
 * @stable
 */
export type StreamId =
  | {
      readonly scope: 'conversation'
      readonly tenantId: TenantId
      readonly conversationId: ConversationId
    }
  | {
      readonly scope: 'run'
      readonly tenantId: TenantId
      readonly conversationId: ConversationId
      readonly runId: RunId
    }

/**
 * One conversation, and everything stored under it.
 *
 * @stable
 */
export interface ConversationScope {
  readonly tenantId: TenantId
  readonly conversationId: ConversationId
}

/**
 * A stable string for one stream, for drivers that key rows or name files by
 * it. Two streams share a key only when they are the same stream.
 *
 * The separator is a character the identifier constructors permit, so a crafted
 * id could in principle collide with a different stream. Each segment is length
 * -prefixed to close that off, which costs nothing and needs no upkeep.
 *
 * @advanced
 */
export function streamKey(stream: StreamId): string {
  const parts =
    stream.scope === 'conversation'
      ? ['c', stream.tenantId, stream.conversationId]
      : ['r', stream.tenantId, stream.conversationId, stream.runId]
  return parts.map((part) => `${part.length}:${part}`).join('/')
}

/**
 * True when both name the same stream.
 *
 * @internal
 */
export function sameStream(a: StreamId, b: StreamId): boolean {
  return streamKey(a) === streamKey(b)
}
