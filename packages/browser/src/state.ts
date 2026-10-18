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

import type { ClientEvent } from '@rrharvey/whorl-client'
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
 * Drops everything provisional and keeps the tree. Call it at the start of
 * every physical connection, the first one included. Deltas carry no `seq`
 * and are never replayed, so what the last connection streamed cannot be
 * trusted to be complete.
 */
export function resetProvisional(state: FoldedState): FoldedState {
  return { tree: state.tree, provisional: resetOnReconnect() }
}
