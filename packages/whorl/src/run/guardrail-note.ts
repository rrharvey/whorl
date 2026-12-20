/**
 * The note a guardrail's retry sends the model, and where it goes in the
 * request.
 *
 * A retry keeps the model's text off the conversation, so the note is never a
 * node on the path. The loop adds it to the blocks the policy chose, after
 * the policy has decided, as one more user block at the end of the request.
 * The text it sends is recorded in full on `context.assembled`, and a rebuild
 * adds the recorded text back with the same function. The two cannot drift.
 *
 * The note uses the plain text part every renderer already writes, so no
 * renderer needs to know about notes. A note in a user block would otherwise
 * read as the user speaking, so it opens with a sentence that says a check in
 * the application held back the model's reply. The `<context>` tag around it
 * is the one the policy puts around a slot the host vouches for, which the
 * data notice explains when the agent has such a slot.
 */

import { markData } from './data-marking.js'
import type { Block } from './render.js'

/**
 * One guardrail's note, as the request carries it.
 *
 * @stable
 */
export interface GuardrailNote {
  /** The guardrail that asked for the retry. */
  readonly guardrailId: string
  /** The text the model reads, tag and lead sentence included. */
  readonly text: string
}

/**
 * The text the model reads for one note: the host's note, after a sentence
 * that says what happened, inside a `<context>` tag named for the guardrail.
 *
 * Every byte here goes into the request, so a change to the wording changes
 * what a run sends. A rebuild reads the recorded text, never this function, so
 * a change here does not break the rebuild of an older run.
 *
 * @advanced
 */
export function guardrailNoteText(guardrailId: string, note: string): string {
  return markData(
    `guardrail:${guardrailId}`,
    'A check in this application held back a reply you wrote, and the user has not ' +
      'seen it. Write the reply again, and follow this note from the check:\n' +
      note,
    'host',
  )
}

/**
 * The blocks with the run's notes added as one user block at the end. With
 * no notes, the blocks come back unchanged.
 *
 * The loop calls this on every step after a retry, and a rebuild calls it with
 * the notes the record states, so both build the same request.
 *
 * @advanced
 */
export function appendGuardrailNotes(
  blocks: readonly Block[],
  notes: readonly GuardrailNote[],
): readonly Block[] {
  if (notes.length === 0) return blocks
  return [
    ...blocks,
    { role: 'user', parts: notes.map((note) => ({ kind: 'text', text: note.text })) },
  ]
}
