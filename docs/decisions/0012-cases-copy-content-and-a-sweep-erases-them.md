# 0012. Cases copy their content, and a sweep erases them

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-datasets.md`.

## Context

A regression suite must last longer than the log does. A case that only pointed into the
log would age out beneath the suite. A copy of a user's content, though, must not
outlive that user's request to erase it without a reason someone stated.

## Decision

`captureCase` copies everything a case needs into the dataset store. Capture refuses
unless the host passes a `basis`, the reason to keep the copy, including whether it
outlives erasure of the source. `sweepErasedSources` checks each case's source and
destroys copies whose basis does not survive erasure. Everything erasable sits under one
`content` field, and the row and its bytes go in one transaction.

## Consequences

- A suite survives log retention.
- A suite sampled from production shrinks as users erase their data.
- A copy can outlive its source until the next sweep.
- Whether a basis is valid needs legal review, not an engineering decision. The basis
  and who asserted it stay on the row for that review.

## Options rejected

- **Pinning content in the log.** Erasing a conversation would have to wait on every
  dataset that pinned it.
- **Registering the dataset store as a reader of deletion marks.** A registered reader
  holds destruction until it catches up, so a lagging dataset would keep deleted bytes in
  the log. It also misses a conversation that was marked and destroyed before the store
  heard.
- **Storing a case's copies as a conversation of their own.** Destroying it would wait on
  the deletion gate, and the copies would show up in conversation listings.
