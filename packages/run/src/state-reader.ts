/**
 * Rebuilds a slot's current state by reading it back off a conversation's or
 * a run's event log, as of a given point in the conversation.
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
  type Initiator,
  type NodeId,
  type RunScopedEvent,
} from '@rharvey/whorl-events'
import {
  foldSlotOperations,
  type FoldedSlotState,
  type SlotDeclaration,
  type SlotMember,
  type SlotOperation,
  type SlotScope,
} from '@rharvey/whorl-slots'
import { CONTEXT_STATE_APPENDED } from './events.js'

interface AnchoredOperation {
  readonly anchor?: NodeId
  readonly operation: SlotOperation
}

const OPS = new Set(['state.set', 'state.clear', 'state.add', 'state.remove'])
const SCOPES = new Set(['conversation', 'run', 'local'])
const INITIATORS = new Set(['model', 'user', 'system'])

function isSlotScope(value: unknown): value is SlotScope {
  return typeof value === 'string' && SCOPES.has(value)
}

function isInitiator(value: unknown): value is Initiator {
  return typeof value === 'string' && INITIATORS.has(value)
}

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

/**
 * Reads one `context.state.appended` event back into an operation, or
 * `undefined` if it does not apply to this slot — including when its
 * `scope` does not match the one being folded. A conversation-scope fold
 * passes `'conversation'`; a run-scope fold passes the declaration's own
 * `scope` (`'run'` or `'local'`), since `run` and `local` operations share
 * one stream and `scope` is the only field telling them apart.
 */
function readAnchoredOperation(
  event: DurableEvent,
  slotName: string,
  scope: SlotScope,
): AnchoredOperation | undefined {
  if (event.type !== CONTEXT_STATE_APPENDED) return undefined
  const payload = event.payload
  if (!isRecord(payload)) return undefined
  if (payload['slot'] !== slotName) return undefined
  if (!isSlotScope(payload['scope']) || payload['scope'] !== scope) return undefined
  const op = payload['op']
  if (typeof op !== 'string' || !OPS.has(op)) return undefined

  const anchorRaw = payload['anchor']
  const anchor = isNonEmptyString(anchorRaw) ? nodeId(anchorRaw) : undefined
  // A record from before `CONTEXT_STATE_APPENDED_VERSION` 3 carries no
  // `initiator` of its own — but before pass 3 of stage 5 every write came
  // straight from a direct host call whose context matched the operation,
  // so the envelope's `initiator` was always the operation's too. That
  // remains the correct fallback for an old record; only a newer, hook-written
  // one can actually disagree, and those always carry the field.
  const initiator = isInitiator(payload['initiator']) ? payload['initiator'] : event.initiator
  const base = { slot: slotName, scope, initiator }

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

/** Shared by {@link foldConversationSlotState} and {@link foldRunSlotState} — everything but which `scope` to filter for. */
function foldAnchoredSlotState(
  tree: ConversationTree,
  viewpoint: NodeId | undefined,
  declaration: SlotDeclaration,
  events: readonly DurableEvent[],
  scope: SlotScope,
): FoldedSlotState {
  const anchored: AnchoredOperation[] = []
  for (const event of events) {
    const read = readAnchoredOperation(event, declaration.name, scope)
    if (read !== undefined) anchored.push(read)
  }
  const ordered = selectByPath(tree, viewpoint, anchored)
  return foldSlotOperations(
    declaration.shape,
    ordered.map((item) => item.operation),
  )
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
  return foldAnchoredSlotState(tree, viewpoint, declaration, events, 'conversation')
}

/**
 * Folds a `scope: 'run'` or `scope: 'local'` slot's state from a run's own
 * event stream, at `viewpoint` (still a conversation node — a run-scope
 * operation still anchors to whatever the conversation head was when it was
 * written, the same as a conversation-scope one). `runEvents` is every
 * durable event on the run's stream, from disk and from whatever the run
 * has staged this session but not yet flushed — see `RunWriter.ownEvents`.
 */
export function foldRunSlotState(
  tree: ConversationTree,
  viewpoint: NodeId | undefined,
  declaration: SlotDeclaration,
  runEvents: readonly DurableEvent[],
): FoldedSlotState {
  return foldAnchoredSlotState(tree, viewpoint, declaration, runEvents, declaration.scope)
}

/**
 * Merges a run's durable events with whatever it has staged this session but
 * not yet flushed, deduping by `seq` — a flushed record shows up in both.
 *
 * Needed because `LogWriter` drops a record out of its own buffer the moment
 * it becomes durable, so a driver read alone would miss a same-step write
 * that hasn't flushed yet. See the note on `RunWriter.ownEvents`.
 */
export function mergeRunEvents(
  durable: readonly DurableEvent[],
  buffered: readonly RunScopedEvent[],
): readonly DurableEvent[] {
  const bySeq = new Map<number, DurableEvent>()
  for (const event of durable) bySeq.set(event.seq, event)
  for (const event of buffered) bySeq.set(event.seq, event)
  return [...bySeq.values()].toSorted((a, b) => a.seq - b.seq)
}
