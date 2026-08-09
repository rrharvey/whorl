/**
 * Rebuilds a slot's current state by reading it back off the conversation's
 * event log, as of a given point in the conversation.
 *
 * Only `context.state.appended` events are read — a `context.state.denied`
 * event recorded a refusal, so it never changed anything and can be
 * skipped. The events that do apply are put in the right order for the
 * given point in the conversation with `selectByPath`, then replayed with
 * the slots package's fold function. If a record looks malformed or
 * unrecognized, it's skipped rather than treated as an error, so that older
 * code can still read a stream a newer version wrote to.
 */

import { selectByPath, type ConversationTree } from '@rharvey/whorl-conversation'
import {
  nodeId,
  type ContentHash,
  type ContentPart,
  type DurableEvent,
  type NodeId,
} from '@rharvey/whorl-events'
import {
  foldSlotOperations,
  type FoldedSlotState,
  type SlotDeclaration,
  type SlotMember,
  type SlotOperation,
} from '@rharvey/whorl-slots'
import { CONTEXT_STATE_APPENDED } from './events.js'

interface AnchoredOperation {
  readonly anchor?: NodeId
  readonly operation: SlotOperation
}

const OPS = new Set(['state.set', 'state.clear', 'state.add', 'state.remove'])
const SCOPES = new Set(['conversation', 'run', 'local'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** A record's `contentHash` looks like `sha256:...`. Anything else is treated as missing. */
function readContentHash(value: unknown): ContentHash | undefined {
  if (typeof value !== 'string' || !value.includes(':')) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return value as ContentHash
}

function readMember(value: unknown): SlotMember | undefined {
  if (!isRecord(value)) return undefined
  if (
    value['kind'] === 'ref' &&
    isNonEmptyString(value['ref']) &&
    isNonEmptyString(value['versionId'])
  ) {
    const contentHash = readContentHash(value['contentHash'])
    return {
      kind: 'ref',
      ref: value['ref'],
      versionId: value['versionId'],
      ...(contentHash === undefined ? {} : { contentHash }),
    }
  }
  if (value['kind'] === 'value' && isRecord(value['value'])) {
    // The content is passed through as-is, without checking every field of
    // its own shape. Rejecting it over one unfamiliar field would throw
    // away the whole member for no good reason.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return { kind: 'value', value: value['value'] as unknown as ContentPart }
  }
  return undefined
}

/** Reads one `context.state.appended` event back into an operation, or `undefined` if it does not apply to this slot. */
function readAnchoredOperation(
  event: DurableEvent,
  slotName: string,
): AnchoredOperation | undefined {
  if (event.type !== CONTEXT_STATE_APPENDED) return undefined
  const payload = event.payload
  if (!isRecord(payload)) return undefined
  if (payload['slot'] !== slotName) return undefined
  if (payload['scope'] !== 'conversation') return undefined
  const op = payload['op']
  if (typeof op !== 'string' || !OPS.has(op)) return undefined
  if (!SCOPES.has(payload['scope'])) return undefined

  const anchorRaw = payload['anchor']
  const anchor = isNonEmptyString(anchorRaw) ? nodeId(anchorRaw) : undefined
  const base = { slot: slotName, scope: 'conversation' as const, initiator: event.initiator }

  if (op === 'state.set') {
    const member = readMember(payload['member'])
    if (member === undefined) return undefined
    return { ...(anchor === undefined ? {} : { anchor }), operation: { ...base, op, member } }
  }
  if (op === 'state.clear') {
    return { ...(anchor === undefined ? {} : { anchor }), operation: { ...base, op } }
  }
  if (!isNonEmptyString(payload['key'])) return undefined
  if (op === 'state.add') {
    const member = readMember(payload['member'])
    if (member === undefined) return undefined
    return {
      ...(anchor === undefined ? {} : { anchor }),
      operation: { ...base, op, key: payload['key'], member },
    }
  }
  // op === 'state.remove'
  return {
    ...(anchor === undefined ? {} : { anchor }),
    operation: { ...base, op: 'state.remove', key: payload['key'] },
  }
}

/**
 * Folds a slot's state from a conversation's raw event stream, at
 * `viewpoint`. `events` is whatever `readStream` returned for the
 * conversation's stream — every durable event on it, not just this slot's.
 */
export function foldConversationSlotState(
  tree: ConversationTree,
  viewpoint: NodeId | undefined,
  declaration: SlotDeclaration,
  events: readonly DurableEvent[],
): FoldedSlotState {
  const anchored: AnchoredOperation[] = []
  for (const event of events) {
    const read = readAnchoredOperation(event, declaration.name)
    if (read !== undefined) anchored.push(read)
  }
  const ordered = selectByPath(tree, viewpoint, anchored)
  return foldSlotOperations(
    declaration.shape,
    ordered.map((item) => item.operation),
  )
}
