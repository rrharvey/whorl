# 0046. A guardrail's retry sends the model a note, never its rejected draft

**Status:** accepted. Recorded on 2026-12-05, when a guardrail gained the `retry` verdict.

## Context

A guardrail could allow a reply, edit it, or replace it with text the host wrote. A reply
that only needed a nudge, such as one with a link the host does not allow, had to become
a fixed text. A host wanted the model to write the reply again, told what was wrong.

The model then needs to learn what was wrong, from somewhere in the request. The run must
also stay one the dev tools can rebuild byte for byte, and the rejected text must never
reach the client or a later turn.

## Decision

A check can return `retry` with a note and a fallback verdict. The loop keeps the text
off the conversation, stages the step as completed, and runs one more step from the same
path. That step's request ends with one user block of notes, which the loop adds after
the policy decided:

- Each note is the host's text inside a `<context source="guardrail:id">` tag, after one
  sentence that says a check in the application held back a reply. That sentence is what
  tells the model the note is not the user's. The data notice explains the tag only when
  the agent has a host slot. The model never sees the draft.
- The block uses the plain text part every renderer already writes. No renderer changes,
  and `RENDERER_VERSION` stays as it is.
- `context.assembled` records each note in `guardrailNotes`, in the exact text sent. A
  rebuild adds the same block with the same function, `appendGuardrailNotes`.
- The notes stay in every later request of the run. The check that asked checks every
  later step, whatever its `covers` says.
- A retry is honored only on a step with no tool calls, while the check has retries left
  under `maxRetries` (default 1), and while the run has a step left. Otherwise the
  fallback is the check's verdict, and the chain goes on after it.
- `resumeTurn` reads the counts from the `guardrail.evaluated` events and the notes from
  the paused step's `context.assembled`.

## Consequences

- The rejected text appears only on `guardrail.evaluated`, tagged `internal`. The
  conversation, the client and every later request are free of it.
- A note is host-trusted text, so a host must not copy the model's text or a person's
  words into it.
- Each retry is a full model call, and a covered step still streams nothing until checked.
- The note block sits outside the policy's budget. The loop measures the rendered bytes
  against the hard limit as it does for every request, so a note that tips a request over
  fails the run with `over-hard-limit`.
- Removing a note at the end of a run would change the request's prefix. Notes stay for
  the run, so this happens only between runs, where the slot block already moves.

## Options rejected

- **Show the model its draft beside the note.** The draft is what the check refused,
  often for content the model was talked into by a tool result. Putting it back in the
  request hands the same content to the model again, and puts it in a request the host
  vouches for.
- **Store the draft and the note as messages on the path.** Every later turn would read
  them, and the client projection would have to hide nodes it otherwise shows.
- **A new rendered part kind for notes.** `RenderedPart` is a closed union that every
  renderer and policy switches on. A new kind breaks each host-written renderer for no
  gain over a tagged text part.
- **A mid-conversation system message.** Some current models do not accept a system
  message after the first turn, and the Anthropic renderer moves every system block to
  the top of the request, which would move the note away from the end.
- **Drop the note after one step.** A retried step that calls a tool answers on a later
  step. Without the note there, the check refuses again and falls straight to its
  fallback.
- **Retry a step that asked for tools.** The text and the calls are one response.
  Dropping the text drops the calls with it, and the check judged only the text.
