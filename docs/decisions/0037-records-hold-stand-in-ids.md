# 0037. Records hold stand-in ids, and erasure deletes the host's mapping

**Status:** accepted. Recorded on 2026-12-05 from the design notes in
`events-reference.md`.

## Context

Events are permanent and nobody edits them. People can still ask for their data to be
deleted. A name or an email inside a record that may never change would make those two
facts collide.

## Decision

The `principal` field holds a stand-in id that the host issued, such as `usr_8f3k2`.
It never holds a name, an email, or a username. The host keeps the table that maps a
stand-in id to a person, outside the event system. To cut the link to a person, the host
deletes that row. Whorl never looks inside the value.

## Consequences

- Records stay unchanged, so everything that trusts them stays correct.
- Deleting the mapping cuts the envelope's link to a person and nothing more. Content in
  a payload can still name someone. Deleting a conversation and tagging content cover
  that part.
- Whether this meets a given deletion request needs legal review, not an engineering
  decision.

## Options rejected

- **Rewrite records to remove the person.** Records that change break every check that
  relies on them staying the same.
- **Encrypt each record with its own key, and destroy the key to erase it.** This breaks
  the same property, and it buys nothing that deleting the mapping does not.
