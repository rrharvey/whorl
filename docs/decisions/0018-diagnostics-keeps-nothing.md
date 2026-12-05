# 0018. Diagnostics keeps nothing, and never holds up a deletion

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`diagnostics.md`.

## Context

Audit keeps records because somebody will ask about them months later. Metrics keeps
records because a bill is a query over them. Diagnostics reports what the framework saw
and what broke, and nobody needs those records to last. Whorl also gates the deletion of
a conversation on a register of readers. A listed reader with no saved position counts
as position 0 and holds back every deletion in the tenant.

## Decision

The diagnostics reader keeps no store and saves no position. It hands every record to a
destination the host supplies and forgets it. It subscribes to the shared hub and starts
at the end of each conversation stream, and at the start of each new run stream. It is
not a projection, and a host must never list it in the deletion register.

Sending a record returns nothing and is never awaited. A destination that throws has its
error swallowed. The shipped destination writes a file, one record per line, and rotates
it.

## Consequences

- A diagnostics destination can never stall a run.
- A restarted reader has a gap for the time it was down. Short retention and best-effort
  delivery already allow for that gap.
- A deletion cannot reach a host's diagnostics destination. Forwarding no content
  ([0020](./0020-diagnostics-sends-shape-never-content.md)) and short retention keep
  that safe.
- Nothing stops a host from listing the reader in the register by mistake. The mistake
  shows up only through reader lag.

## Options rejected

- **A table in the log's own database.** The reference driver is `node:sqlite`, which is
  synchronous, so each write would put disk time in the middle of a model call. Rows
  beside the audit and metrics rows would also invite a host to add diagnostics to the
  deletion register.
- **A list of sinks on the run writer.** The writer would then have to decide whether the
  rest still run when one throws. A separate `tee` helper answers that once.
