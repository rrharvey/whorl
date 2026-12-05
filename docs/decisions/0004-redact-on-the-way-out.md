# 0004. The log keeps everything, and readers strip what they pass on

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

Different readers may see different things. Audit and the dev tools need system prompts
and tool arguments. A browser client must not see them, and must never see another
tenant's data. A tenant is one customer's isolated space. Whorl has to decide where that
content gets removed.

## Decision

Whorl writes everything to the log. Each reader removes what its consumers must not see
when it reads. For the client, `packages/client` does this. By default a client sees only
the user's own words and the model's reply. An event type the client code does not know
is left out entirely, so a new type cannot leak by accident.

Because the log holds everything, code that reads the storage driver directly gets no
protection. A new reader goes through an existing projection or gets a security review.
The review asks which payload fields it reads by name, whether it copies whole payloads
into what it stores, and whether its destination strips content to the same standard.

## Consequences

- Audit and the dev tools see the full record. The client sees only what is safe.
- Adding a reader with different needs takes no change to what is written.
- The raw log is sensitive. A debugging script or an analytics job on it needs the same
  review as any other reader.
- A reader that reads no content today still needs the review. Its code can change, and
  a rule that trusted today's code would not notice.

## Options rejected

- **Stripping content when it is written.** Audit needs content the client must never
  see. Stripping at write time would take it from every reader at once.
