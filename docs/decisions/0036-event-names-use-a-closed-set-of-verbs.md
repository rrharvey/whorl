# 0036. Event names end in a verb from a closed set

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`events-reference.md`.

## Context

Event types are dotted names such as `tool.call.requested`. Readers subscribe by
prefix, and they often handle every type that ends in the same verb the same way.

## Decision

The last part of every type name is a verb from a fixed list. A new event type reuses a
verb from that list, or its author makes the case for adding one. `marked` was added
for a deletion mark, because `requested` promises a later event with the outcome, and a
deletion destroys the stream that outcome would be written on.

## Consequences

- A reader can write one handler for every `*.failed` event and trust what it means.
- `requested` always has a partner event with the outcome, so pairing the two is safe.
- Adding a verb is a small design step. It cannot happen by accident in a pull request
  that only meant to add an event.

## Options rejected

- **An open set of verbs.** Words such as `finished`, `done`, `ended` and `complete`
  would creep in and mean slightly different things. No reader could write generic
  handling against that.
