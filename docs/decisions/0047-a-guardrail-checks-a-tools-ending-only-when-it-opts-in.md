# 0047. A guardrail checks a tool's ending only when it opts in

**Status:** accepted. Recorded on 2026-12-05, when a guardrail gained `checksEndTurn`.

## Context

A tool's result can end the turn with a text of its own, and the run then takes no model
step. Guardrails judged only the model's replies, on the reasoning that the tool's own
code wrote the ending. But a tool can pass on words from a source the host does not
control, such as a web page's summary, and those words reach the user unchecked. The
text also rode `tool.call.completed` tagged `model-output`, so a client read it as soon
as the tool finished.

## Decision

A guardrail that sets `checksEndTurn: true` judges every ending, after the step's tools
have run and before the answer is written. Its input says `subject: 'ending'` and names
the call in `fromToolCall`. The checks run as a chain, as on a reply, and `covers` is not
asked.

- An allow, a replace or an edit ends the turn with the chosen text.
- A verdict that leaves no text drops the ending, and the model answers on its own step.
- A retry drops the ending too, and the model's step carries the note, under the same
  limits as a retry on a reply.
- While any guardrail checks endings, `tool.call.completed` tags the text `internal`.

`resumeTurn` runs the same check through the same function.

## Consequences

- A host that never opts in sees no change, in behavior or in the bytes it records.
- A host that opts in no longer streams an ending's text to the client from the tool
  event. The client reads the answer on the assistant message.
- A dropped ending costs one model step. The tool's result is on the path, so the model
  answers from it.

## Options rejected

- **Check every ending with every guardrail.** Most checks are written for model output,
  and a check that refuses a fixed sentence the host wrote would break hosts that rely on
  endings today.
- **Apply a retry's fallback on an ending.** No model wrote the text, so there was nothing
  to ask again. Dropping the ending lets the model write the answer with the note, which
  is what a retry asks for, at the cost of the one model step it costs on a reply.
- **Leave the text `model-output` on the event.** A client would read the text before the
  check decided, so a refused ending would still reach the user.
