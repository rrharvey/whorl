# 0034. The cache mark follows only this step's layout

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`provider-caching.md`.

## Context

The default policy marks where the stable front of a request ends, so the provider can
cache it. It needs a rule for where that is.

## Decision

The policy decides from this step alone: where the slot block sits, and whether it
dropped any messages this step. With nothing dropped it marks the last transcript
message, plus the end of the slot block when the block is in front. With messages
dropped it marks the front slot block, or the system prompt. It uses at most two marks.

## Consequences

- A rebuild places the marks without reading any other turn's record.
- With the slot block in front, a step whose slots changed pays to cache the transcript
  again.

## Options rejected

- **Mark the transcript only when the slots match the previous step.** A run starts with
  no record of the previous turn's slots, so the check fails on every turn's first step.
- **Treat whatever eviction cannot reach as stable.** Eviction drops the oldest first, so
  what it cannot reach is the newest messages, at the end. That is not a front.
