# 0023. A driver's append is durable when it returns

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `storage.md`.

## Context

A storage driver could take records in one call and make them durable in a second call.
Many logging systems work that way. Whorl already buffers events itself and decides when
to write them, because the guarantee that a crash never leaves a gap in a stream depends
on that buffer being right.

## Decision

Whorl's `StorageDriver` has one call, `append`, and the records are on disk when it
returns. The driver keeps no buffer of its own.

## Consequences

- The no-gaps guarantee depends on one buffer, the one Whorl owns. A driver cannot break
  it by holding records it has accepted but not stored.
- The SQLite driver runs each append as `BEGIN`, insert the batch, `COMMIT`. The write
  lock is held for microseconds.
- A driver cannot speed up by accepting records early. The disk sync costs about a
  millisecond, and the inserts cost microseconds, so there was little to gain.

## Options rejected

- **Accept, then a separate flush call.** It creates a second buffer in the driver, and
  both buffers must be right for the no-gaps guarantee to hold. In SQLite it also means
  a transaction held open for a whole step, which blocks every other writer on the file.
