/**
 * Turns the tool content a run recorded into what one scorer may read.
 *
 * Three decisions live here. The policy is checked before any blob is touched,
 * so content a scorer may not see is never fetched for it. A dropped secret has
 * no value to reveal, whatever the policy says. A failed blob read becomes a
 * state the scorer can see, because a throw out of here would stop the reader,
 * and a stopped reader holds a conversation's deletion for as long as the process
 * lives.
 */

import type { ContentPart } from '../events/index.js'
import type { ContentTag } from '../events/tags.js'
import type { ConversationScope, StorageDriver } from '../log/index.js'
import type {
  ToolCallContent,
  ToolContent,
  ToolContentMetadata,
  ToolContentPolicy,
} from './scorer.js'

/** A call as the fold holds it while the run is going: raw parts, nothing read yet. */
export interface HeldToolCall {
  readonly toolCallId: ToolCallContent['toolCallId']
  readonly name: string
  outcome: ToolCallContent['outcome']
  isError?: boolean
  arguments?: ContentPart
  result?: ContentPart
}

/** Fetches a blob by uri. `undefined` when the conversation does not hold it. */
export type BlobReader = (uri: string) => Promise<Uint8Array | undefined>

/**
 * A reader good for one run's ending. Two scorers that read the same blob, or one
 * tool result repeated across calls, cost one read.
 *
 * A read that fails because the projection is stopping rejects at the caller
 * instead of coming out as unavailable. The driver going away is no fact about
 * the run, and the next start folds this ending again.
 */
export function createBlobReader(
  driver: StorageDriver,
  scope: ConversationScope,
  signal: AbortSignal,
): BlobReader {
  const reads = new Map<string, Promise<Uint8Array | undefined>>()
  return (uri) => {
    let read = reads.get(uri)
    if (read === undefined) {
      read = driver.readBlob(scope, uri)
      reads.set(uri, read)
    }
    return read.catch((error: unknown) => {
      if (signal.aborted) throw error
      throw new BlobReadError()
    })
  }
}

/** Says a storage read failed, without keeping anything the error might quote. */
class BlobReadError extends Error {}

/** The calls one scorer declared, resolved under its policy, in request order. */
export function resolveToolCalls(
  held: readonly HeldToolCall[],
  policy: ToolContentPolicy,
  readBlob: BlobReader,
): Promise<readonly ToolCallContent[]> {
  const tools = new Set(policy.tools)
  const revealTags = new Set(policy.revealTags)
  return Promise.all(
    held
      .filter((call) => tools.has(call.name))
      .map((call) => resolveCall(call, revealTags, readBlob)),
  )
}

async function resolveCall(
  call: HeldToolCall,
  revealTags: ReadonlySet<ContentTag>,
  readBlob: BlobReader,
): Promise<ToolCallContent> {
  const [args, result] = await Promise.all([
    call.arguments === undefined ? undefined : resolve(call.arguments, revealTags, readBlob),
    call.result === undefined ? undefined : resolve(call.result, revealTags, readBlob),
  ])
  return {
    toolCallId: call.toolCallId,
    name: call.name,
    outcome: call.outcome,
    ...(call.isError === undefined ? {} : { isError: call.isError }),
    ...(args === undefined ? {} : { arguments: args }),
    ...(result === undefined ? {} : { result }),
  }
}

async function resolve(
  part: ContentPart,
  revealTags: ReadonlySet<ContentTag>,
  readBlob: BlobReader,
): Promise<ToolContent> {
  const metadata: ToolContentMetadata = {
    mediaType: part.mediaType,
    bytes: part.bytes,
    hash: part.hash,
    tags: part.tags,
  }
  // A tag this list does not name fails the check, and so does no tag at all.
  // That is what makes untagged content restricted here with no separate case.
  if (!part.tags.some((tag) => revealTags.has(tag))) return { ...metadata, state: 'withheld' }

  switch (part.kind) {
    case 'inline':
      return { ...metadata, state: 'revealed', text: part.data }
    case 'ref':
      return resolveRef(part.uri, metadata, readBlob)
    case 'dropped':
      return { ...metadata, state: 'withheld' }
    default:
      // A kind a later build writes. Nothing here knows what it holds.
      return { ...metadata, state: 'withheld' }
  }
}

async function resolveRef(
  uri: string,
  metadata: ToolContentMetadata,
  readBlob: BlobReader,
): Promise<ToolContent> {
  let bytes: Uint8Array | undefined
  try {
    bytes = await readBlob(uri)
  } catch (error) {
    if (!(error instanceof BlobReadError)) throw error
    return { ...metadata, state: 'unavailable', reason: 'unreadable' }
  }
  if (bytes === undefined) return { ...metadata, state: 'unavailable', reason: 'missing' }
  try {
    return {
      ...metadata,
      state: 'revealed',
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    }
  } catch {
    return { ...metadata, state: 'unavailable', reason: 'unreadable' }
  }
}
