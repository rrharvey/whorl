# 0033. Assembly decides first, renders second, and records its choices

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`context-record.md` and `default-assembly-policy.md`.

## Context

Live assembly and a later rebuild must produce the same bytes. Some of assembly's choices
depend on measuring sizes, and measuring can change between versions.

## Decision

A policy's `decide` returns the blocks to send and the deviations that explain every
choice the messages do not imply, such as a dropped message. A separate renderer turns
blocks into bytes. A rebuild calls the policy's `replay`, which builds the blocks from
the recorded deviations with the same builder code, then calls the same renderer. After
rendering, the loop measures once, and fails the step if it is still too big.

## Consequences

- A rebuild never measures, so nobody has to keep an old estimator runnable.
- "What we did" and "what we say we did" share one builder and cannot drift.
- A deviation kind a policy does not know stops its replay. It never decides again.
- Unpaired tool calls are resolved before measuring, because an added result has a size.

## Options rejected

- **One pass that decides and renders together.** It is a classic source of silent
  difference between live assembly and rebuild.
- **A second round of drops after rendering.** A loop between measuring and deciding puts
  a decision inside rendering, which a rebuild would have to repeat.
- **Cutting part of a message to fit.** A missing message is visible. Half a message looks
  like damage and sends text the conversation does not contain.
