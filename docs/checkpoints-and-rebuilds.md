# Checkpoints and rebuilds

<!-- covers: packages/whorl/src/log/projection.ts packages/whorl/src/log/gate.ts packages/whorl/src/log/lag.ts packages/whorl/src/http/projections.ts -->

Whorl records every [event](./glossary.md#event) in a [log](./glossary.md#log), an ordered list kept on disk. Your cost
figures, audit trail and eval scores are each worked out by reading that log. Whorl calls
each of them a [projection](./glossary.md#projection): a view built from the log, the way a checked-out
working tree in git is a copy you can delete and rebuild from the commit history.

Each projection reads the log at its own pace, so it needs to remember how far it got. This
page explains how it does, how to rebuild one, and why a deletion sometimes waits for one.

A [checkpoint](./glossary.md#checkpoint) is a projection's saved bookmark. It says "this reader has handled this
stream up to this position." The storage driver saves the bookmarks, and two things
depend on them:

- **Restarts.** A restarted projection carries on from its bookmark. It does not replay
  everything from the start, which can be the difference between a second and an hour.
- **Deletion.** Whorl destroys a [conversation](./glossary.md#conversation) only after every registered reader's
  bookmark has passed everything being deleted. No reader is left with a hole it can
  never fill.

Every projection accepts one deal. Whorl may hand a reader the same event twice, but it
never skips an event that was written. So every reader must be safe to feed the same
event twice. Adding a cost to a running total twice fails that test. Writing a row keyed
by the event's id passes it. A duplicate can be handled. A hole in an audit trail
cannot, because nothing knows it is there.

The driver methods behind this page are in [`storage.md`](./storage.md).

## What a checkpoint is

A checkpoint holds a reader name, a [stream](./glossary.md#stream) and a `seq`. A stream is one ordered list of
events. Each conversation has its own stream, and so does each [run](./glossary.md#run), Whorl's work on one
turn of the conversation. `seq` is an event's position in its stream, counting from 1.
The checkpoint holds no other data. Each reader stores its own output.

`loadCheckpoint` returns 0 for a reader that never saved one. A new reader starts
reading at 1.

**A checkpoint records how far a reader has read, not how far it found something to
write.** A reader that finds nothing it cares about in a stream still moves its
checkpoint to the end. Most run streams hold nothing audit keeps. If audit moved its
checkpoint only when it wrote, it would sit at 0 on those streams, and no conversation
without a tool call could ever be destroyed. The projections Whorl ships all behave this
way, and any reader you register must too.

## Save the output first, then the checkpoint

Make the projection's own output durable, then move the checkpoint. Deletion destroys
records once every reader has passed them, so a checkpoint ahead of its output would let
deletion destroy data nobody read. The driver cannot enforce this order, because it does
not know what a reader writes.

The two writes are separate, so a crash can land between them. After the restart, the
reader handles those events again. That is the duplicate every reader must survive.

### One transaction in SQLite and Postgres

A projection that stores its output in the same database as the log can write its rows
and its checkpoint in one transaction, and then there is no gap.

- **SQLite.** `@rharvey/whorl/sqlite-stores` writes the checkpoint row itself through
  the driver's connection, because `saveCheckpoint` opens its own transaction and SQLite
  refuses one inside another. It reads the driver's `PRAGMA user_version` and refuses a
  schema it was not checked against.
- **Postgres.** The Postgres driver exports `saveCheckpointWith`, which writes the
  checkpoint through a connection the caller already holds inside its own transaction.
  `@rharvey/whorl-postgres/stores` uses it.

A projection that depends on the single transaction works only on these two drivers.

### Two smaller rules

- **A checkpoint may move backwards.** The driver allows it, because it cannot tell a
  rebuild from a mistake. Never do it to a reader that something is reading from. The
  rebuild section explains why.
- **Checkpoints take no [epoch](./glossary.md#epoch).** An epoch lets a new writer take over a stream, and a
  reader does not write. Two processes that share a reader name overwrite each other's
  checkpoints, so a reader name must name one reader and stay the same across restarts.

## Waiting for a reader: `waitFor`

A user sends a message, the write returns, and the next read has to show the message.
`Projection.waitFor(stream, seq)` waits until the projection has read to that `seq`.
Audit, metrics and scores all have it, because they share the projection code in
`@rharvey/whorl/log`. It throws `ProjectionStoppedError` when the projection stopped
before reaching the position.

## Following and letting go of a conversation

`followConversation` tells a projection to read a conversation's own stream and every
run stream under it. It checks for new run streams about once a second. Calling it again
for a conversation already followed starts nothing new, so a [host](./glossary.md#host) can call it on every
request.

A host built on `createHttpHost` calls neither method, as the next section shows. A host
that runs a projection some other way calls both.

`unfollowConversation` lets go of one conversation:

- A fold already running finishes and writes its checkpoint. A fold is the function a
  projection runs over new events.
- A `waitFor` still waiting on one of those streams throws `ProjectionStoppedError`.
- The checkpoints stay. Following the conversation again picks up where it left off.

An unfollowed conversation's checkpoints stand still, and that holds up its deletion.
The deletion mark is written to the conversation's stream after the unfollow, and the
deletion gate waits for every registered reader to pass it. A host that unfollows idle
conversations must follow one again before asking to destroy it. `createHttpHost` does this
when a request marks a conversation deleted: marking it is a write, so its projections follow
it for at least one more sweep and read the mark.

## Running metrics and audit on the HTTP host

Pass your projections to `createHttpHost` as `projections`, and the host follows and lets go
of each conversation for you.

<!-- docs-check setup
import { createHttpHost, type HttpHostOptions } from '@rharvey/whorl/http'
import { createAuditProjection, type AuditStore } from '@rharvey/whorl/audit'
import { createMetricsProjection, type MetricsStore } from '@rharvey/whorl/metrics'
declare const options: Omit<HttpHostOptions, 'projections' | 'idleWriterSweepMs'>
declare const metricsStore: MetricsStore
declare const auditStore: AuditStore
-->

```ts
const host = createHttpHost({
  ...options,
  projections: (log) => [
    createMetricsProjection({ ...log, store: metricsStore, onError: console.error }),
    createAuditProjection({ ...log, store: auditStore, onError: console.error }),
  ],
  idleWriterSweepMs: 10 * 60_000,
})
```

`projections` is a function because the host owns the stream hub. The host calls it once
and hands over its `driver` and `hub`, so a projection wakes as soon as a run writes. The
[OpenTelemetry reader](./opentelemetry.md) is a projection too, and goes in the same list.

- **Following.** The host follows a conversation when a request opens its writer, as every
  message does. Watching a conversation's stream does not count.
- **Letting go.** Each followed conversation costs a timer and a subscription. The idle sweep
  that closes a conversation's writer also lets go of it, and the saved
  checkpoint lets the next message resume from there. With no
  `idleWriterSweepMs`, the host follows every conversation it has written until it closes.
- **Closing.** `close` lets the projections read what the runs it stopped wrote, then stops
  them. After a crash, a conversation's last events are counted the next time somebody writes
  to it.
- **Failures.** A projection that fails never fails a request. Its own `onError` hears about
  it, so always set one.

The diagnostics reader does not go in this list. It keeps no checkpoint, so following a
conversation again would send its old runs a second time. Call `followConversation` and
`unfollowConversation` on it yourself.

## Measuring lag

`readerLag` in `@rharvey/whorl/log` reports a reader's position and how far it is from
the end of the stream. It reads the driver, never the reader, because a reader that
stopped for good cannot answer for itself. `watchReaderLag` in
`@rharvey/whorl/diagnostics` checks every reader once a minute by default, and reports
a fault for each one whose lag is above a threshold, 0 by default.

Lag says whether a reader needs attention. It does not say whether an erasure is late. A
reader can be thousands of records behind and healthy, or three behind and stuck. The
deletion deadline below answers the second question.

## The deletion gate

`destroyMarkedConversation` in `@rharvey/whorl/conversation` runs the gate. It reads
every reader's checkpoint on every stream under the conversation, and destroys the
conversation only when the slowest reader has passed the end.

The gate compares the checkpoints against a register of expected readers, which the host
passes in. The driver can report the checkpoints it holds, but it cannot say who ought
to have one. A registered reader with no checkpoint counts as position 0 and holds up
every deletion, which is the safe direction.

- **The register has no default.** A host that runs no projections passes an empty one
  on purpose. A default could not tell that host from one that forgot its projections.
- **Register only readers that save checkpoints.** Diagnostics and the client stream keep
  none, and registering one would hold up every deletion in the [tenant](./glossary.md#tenant).
- **Leave the OpenTelemetry reader out.** It saves checkpoints and stores no records, so a
  deletion has nothing to wait for.
- **To retire a reader, remove it from the register.** Deletion stops waiting for it at
  once. The reader itself keeps running until you stop it.
- **Never reuse a retired name.** The new reader would resume from the old one's
  position.
- **Mark a reader that is still catching up as excluded.** A rebuild starts at 0, and it
  would otherwise hold every deletion until it finishes.

[Record 0026](./decisions/0026-deletion-waits-for-a-register-of-readers.md) explains
why the register has no default and why there is no force flag.

### A deadline: `overdueAfterMs`

A host may set a deadline for each deletion, measured from the moment the conversation
was marked. Past it, the gate returns `readers-overdue` in place of `readers-behind`,
with when the mark landed, how long it has waited, and which readers hold it up. Whorl
still destroys nothing and skips no reader. Letting a deletion through past a stuck
reader is a person's decision: they remove the reader from the register.

With no deadline set, a deletion is never overdue.

Two limits matter during an incident:

- **Whorl reports the overdue outcome only to the caller.** `destroyMarkedConversation`
  runs only when a host calls it. The host raises its own alarm.
- **A host has to come back and ask.** `findMarkedConversations` walks a tenant's
  conversations in id order and returns every deletion still waiting, longest wait
  first. A tenant is one of the host's customers, kept apart from the others.

## Rebuilding a projection

A client that has seen an event must never stop seeing it. So never rebuild a projection
by moving its checkpoint back to 0. It would serve less and less data while it rebuilt,
and the deletion gate would drop to 0 with it.

Rebuild this way instead:

1. Build the new version under a second reader name, registered as catching up.
2. Let it catch up.
3. Move reads over to it, and register it as a normal reader, at the same moment.

A projection cannot be rebuilt from the log across a destruction. A destroyed
conversation's records are gone, so a rebuilt reader has a hole where it was. For audit,
the old store's rows are the only copy of what that conversation did. This is the reason
destruction waits for every reader first.
