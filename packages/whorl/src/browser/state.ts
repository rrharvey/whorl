/**
 * The two layers a client folds from the stream, moved together.
 *
 * The tree comes from durable events alone. The provisional layer holds what
 * is still in flight: streamed text, and tool calls whose result has not
 * landed in the tree yet. A provisional tool call is checked against the tree
 * after every event, so the two have to move in one step.
 *
 * `client.ts` folds through here, and so do the protocol fixtures, so the
 * fixtures prove the same code the shipped client runs.
 */

import type { ClientEvent } from '../client/index.js'
import { applyClientEvent as applyToTree, EMPTY_TREE, type ConversationTree } from './fold.js'
import {
  applyClientEvent as applyToProvisional,
  EMPTY_RECONCILED,
  reconcileAgainstTree,
  resetOnReconnect,
  type ReconciledState,
} from './reconcile.js'

export interface FoldedState {
  readonly tree: ConversationTree
  readonly provisional: ReconciledState
}

export const EMPTY_FOLDED_STATE: FoldedState = { tree: EMPTY_TREE, provisional: EMPTY_RECONCILED }

/** Folds one event into both layers. */
export function foldEvent(state: FoldedState, event: ClientEvent): FoldedState {
  const tree = applyToTree(state.tree, event)
  const provisional = reconcileAgainstTree(applyToProvisional(state.provisional, event), tree)
  return { tree, provisional }
}

/**
 * Drops the streamed text and keeps the tree and the watched run's tool calls.
 * Call it at the start of every physical connection, the first one included,
 * with the run that connection watches.
 */
export function resetProvisional(
  state: FoldedState,
  watchedRunId: string | undefined,
): FoldedState {
  return { tree: state.tree, provisional: resetOnReconnect(state.provisional, watchedRunId) }
}
