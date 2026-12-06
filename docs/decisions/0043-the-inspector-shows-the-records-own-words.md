# 0043. The inspector shows the record's own words

**Status:** accepted, except for the tabs, which
[record 0049](./0049-the-inspector-is-one-outline.md) replaced. Recorded on 2026-12-05
from the design notes in `devtools-inspector.md`.

## Context

The inspector is the dev tools panel that shows one model call, tool call or run. Its
readers are developers who go on to search the code and the log for what they saw.

## Decision

Every label is the field's name as the event payload spells it, and every value is the
recorded value, in full. Text shows character for character. The panel shows nothing the
record does not hold. A model call's panel has tabs, with Request first, because what was
sent is the question asked most.

## Consequences

- A developer can search the code or the log for any label they see.
- Plain explanations move to tooltips.
- A figure the record does not hold, such as a first-token time the provider did not
  report, is left out and never estimated. The one estimate, a block's token size, is
  marked `est.`.

## Options rejected

- **Plain sentences in place of field names.** The first panel did this. A developer
  had to translate "the last word" back to `stopReason` before they could search for it.
- **One long scroll of sections.** The 0.9.3 panel had no tabs, and the request ended up
  at the bottom.
- **Hide a rebuild whose hash does not match.** The rebuild is still the closest thing to
  what was sent, so the panel shows it under a warning.
- **"Copy as curl".** The record vouches for the body only. The provider's URL and
  headers are not in it.
