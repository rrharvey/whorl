# 0003. Streamed text stays out of the log

**Status:** accepted, except that
[record 0082](./0082-a-tools-progress-is-a-hint-nothing-depends-on.md) added a transient event that
repeats nothing. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

A model writes its reply in small pieces, and users expect to see each piece as it
arrives. A long reply can produce thousands of pieces. If each piece were a logged event,
the log would fill with records that say nothing the finished reply does not say again.
Each piece would also wait for a disk write before the user saw it.

## Decision

Whorl sends the pieces of a reply, and the pieces of a tool call's arguments, on a
separate live channel. These transient events never enter the log and have no `seq`.
Each one repeats something a later durable event carries, such as the finished message.
The live channel may drop or merge pieces.

## Consequences

- The log stays small, and every event in it is a fact worth keeping.
- A user sees text as soon as the model writes it.
- A client that reconnects does not get the pieces it missed. It gets the finished reply
  once it is logged.
- A client must order pieces without `seq`. Each piece carries the id of its model
  request and its own counter for that.
- If a reply is cut off, the text the user saw is recorded on the failure event and as
  an interrupted message, so the log agrees with what the user saw.

## Options rejected

- **Logging every piece.** The log would grow with every reply, and each piece would pay
  for a disk write.
