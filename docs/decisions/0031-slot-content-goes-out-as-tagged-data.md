# 0031. Slot content goes out as tagged data, written by the policy

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`slot-content-trust.md` and `default-assembly-policy.md`.

## Context

Slot content often comes from outside the host's control: files, web pages, tickets. Text
in it can try to give the model orders. The model needs to know which text is data and
which is instruction, and a developer needs to see exactly what the model saw.

## Decision

The default policy puts slot content in a user-role block, never in the system prompt.
It wraps each member in `<untrusted_data>` or, for a slot the host vouches for,
`<context>`, escapes any copy of those tags inside the text, and ends the system region
with a notice that explains them. The policy writes all of this. The renderer sends the
text as it stands.

## Consequences

- The record and the dev tools show the exact text the model read, escaping included.
- One marking works for every provider, since none has its own marking for data inside a
  message.
- Each data part still carries its source and trust beside its text, so a renderer could
  send untrusted text through another channel later.

## Options rejected

- **Slot text in the system prompt.** Text there reads as instructions, so anything
  written into a slot could direct the model.
- **A tag name that changes on every request.** Some research on this attack recommends
  it. It puts new bytes at the front of every request, so nothing after them can be
  cached, and it needs randomness, which a rebuild cannot repeat.
- **The renderer adds the tags.** The record and the dev tools would show the text
  without them, and the escaping would be invisible.
- **Host content wrapped as untrusted, or moved into a tool result.** As untrusted data, a
  user's stated limits become something to doubt. In a tool result, they land where
  Anthropic's guidance warns instructions may be ignored.
