# 0024. The epoch is a number, and a write must match it exactly

**Status:** accepted. Recorded on 2026-12-05 from the design notes in `storage.md`.

## Context

Each stream has an epoch. Every time a writer opens a stream, the driver gives it a new
epoch, and a write with an older epoch is rejected. The driver needs a rule for what an
epoch is and how to compare one.

## Decision

The epoch is a number. The driver accepts a write only when the handle's epoch equals
the stream's current epoch. The check runs in the same transaction as the insert. The
conformance kit tests the rule on every driver.

## Consequences

- The conformance kit can test every driver the same way, because it knows what a newer
  epoch looks like.
- A stream restored from a backup rejects every writer from before the restore. Those
  writers hold an epoch the restored stream never issued.
- A driver built on a lease service, such as etcd, must map its lease to a number.

## Options rejected

- **An opaque token, such as a lease id.** A driver could return its store's own lease,
  but then only that driver would know what "older" means, and the kit could not test
  the ordering.
- **Accept any epoch at or above the current one.** After a restore from backup, a
  writer from before the restore can hold a larger epoch than the restored stream, and a
  "greater or equal" check would let it write.
