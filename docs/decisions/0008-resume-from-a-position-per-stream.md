# 0008. A client resumes from one position per stream

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

A client that loses its connection in the middle of a run must catch up without
replaying the whole conversation. A client watches two kinds of stream at once: the
conversation's stream and the stream of the run in progress. Each stream counts its own
events with `seq`.

## Decision

A client sends the last `seq` it saw on each stream, as `sinceConversationSeq` and
`sinceRunSeq`. The host sends every durable event after those positions, then joins the
client to the live stream. The client drops any event whose `id` it already has, which
covers the overlap around the reconnect.

## Consequences

- Catching up costs only the events the client missed.
- The client keeps a small set of recent event ids, because the positions already stop
  the host from sending old events.
- Streamed text is not replayed, because it has no `seq`. The client gets the finished
  reply when it is logged.
- A client can catch up for as long as the log holds the conversation. Only deletion
  shortens that.

## Options rejected

- **The resume header built into server-sent events (`Last-Event-ID`).** It holds one
  value, and does not say which stream it belongs to. A client would have to look inside
  payloads to know which position to move.
