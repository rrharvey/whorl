# 0021. A wake-up is a hint, never data

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`scaling.md`.

## Context

A reader that follows a stream live needs to learn when a writer appends. On one machine
the writer can tell the reader directly. Across machines the news has to travel over
something, and a durable message broker is a large piece of infrastructure to run just
to say "look again."

## Decision

Whorl treats every notice of an append as a hint. A notice carries how far the stream
now reaches and nothing else. The reader always takes the records themselves from the
log. `StreamHub` keeps a slow poll running on every stream as a backstop, so a lost
notice only delays a reader.

## Consequences

- A wake-up that is late, repeated, or lost costs a reader a moment of waiting and
  nothing else.
- Cheap, lossy transports are valid: Postgres `LISTEN/NOTIFY`, Redis pub/sub, NATS
  without persistence.
- Streamed deltas can travel over the same kind of transport, because the durable event
  that follows replaces each one.
- A driver's `watch` method is optional and can be built on whatever change feed the
  store has.
- Every followed stream pays for the backstop poll, even when wake-ups are reliable. A
  host that trusts its wake-ups passes `trustedWake` to start on the slow schedule.

## Options rejected

- **A durable broker carrying the records.** Readers would then have two sources of
  truth, the broker and the log, and the broker would need to be kept as reliable as the
  database.
