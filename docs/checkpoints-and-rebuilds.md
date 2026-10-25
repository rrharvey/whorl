# Checkpoints and rebuilds

Every projection reads the log at its own pace, and a checkpoint is its saved bookmark:
"this reader has processed this stream through this position." The driver stores those
bookmarks, and two things depend on them. A restarted projection resumes where it left
off instead of replaying everything from the beginning, which is the difference between a
second and an hour. And deletion waits on them: a conversation is destroyed only after
every registered reader's bookmark has passed everything being deleted, so no reader is
left with a hole it can never fill.

Reading the log this way comes with one deal, and every projection signs it. Delivery is
at-least-once: an event can be processed twice, and a written event is never skipped. So
every reader must be safe to feed the same event twice, and in exchange no reader ever
has a silent gap. Adding a cost to a running total twice fails that test. Writing a row
keyed by the event's id passes it.

This page covers the rules that keep checkpoints honest, the helper that waits for a
projection to catch up, letting go of a conversation, the lag measurement, how to rebuild
a projection without anyone noticing, and the register of readers that gates deletion. The driver methods behind all
of it are in [`storage.md`](./storage.md).

## What a checkpoint is

A checkpoint holds a reader name, a stream, and a `seq`. There is no payload column, and
each reader owns its own output and its own durability. `loadCheckpoint` returns where a
reader left off, and 0 when it has never saved one, the same "nothing yet" value the
stream tail uses, so a new reader and an empty stream both start reading at 1.

**A checkpoint is a read position, never a "found something" position.** A reader that
processes a stream and finds nothing it cares about still moves its checkpoint to the
end. The deletion gate depends on this completely: most run streams contain nothing in
audit's scope, so a reader that only checkpointed when it wrote something would sit at 0
on them forever, and no conversation without a tool call could ever be destroyed. The
projections this framework ships behave this way, and any reader added to the register
below has to as well.

## Move the output first, the checkpoint second

The one ordering rule: make the projection's own output durable, then move the
checkpoint. Never the other way round. A checkpoint that runs ahead of the work it claims
is the dangerous mistake here, because deletion destroys records once every reader has
passed them, and an optimistic checkpoint lets it destroy data nobody ever read.

Nothing enforces the order. The driver cannot, because it has no idea what a reader
writes or where. It stores the number it is handed. That is why the rule is written down.

**The two writes are not atomic, so a crash can land between them.** The output is
durable, the checkpoint still names an earlier position, and the restart processes those
events a second time. That is the trade, made on purpose: duplicates are a reader's
problem, and a reader can be built for them, while a hole in an audit trail is nobody's
problem to fix, because nothing knows it is there.

**The SQL drivers can close that gap, and leaning on it costs portability.** Every
stream lives in one SQLite file, so a reader whose own output lives there too can write
its rows and its checkpoint in one transaction, and then there is no gap to survive. It
cannot go through `saveCheckpoint` to do it, because that method opens its own
transaction and SQLite refuses one inside another, so the reader writes the
`checkpoints` row itself through the exposed connection. `packages/sqlite-stores` is that
reader, for the shipped projections. It sits above the driver and above the projection
packages, because writing the row itself is the one job that needs to know both the
record shapes and the driver's tables. It reads the driver's `PRAGMA user_version` and
refuses a schema it has not been checked against, so a change to the driver's tables is a
loud error there instead of a silent break. The Postgres driver offers the same thing
more directly. It exports `saveCheckpointWith`, which writes the checkpoint row through a
connection the caller already holds inside its own transaction. `packages/postgres-stores`
uses it, so those stores never write the driver's tables themselves and have no driver
version to check. A driver backed by S3 could never offer this, so a projection that
depends on the atomicity depends on SQLite or Postgres.

Two smaller rules round it out. Moving a checkpoint backwards is allowed, because the
driver has no way to tell a rebuild from a mistake. The rebuild section below says why
you should never do it on a reader being served from. And checkpoints take no epoch, like
reads: a reader does not own the stream, and a new writer does not invalidate a reader's
position. Two processes sharing one reader name will overwrite each other, so a name has
to identify one reader and survive its restarts.

None of this is novel. A checkpoint is the same object Kafka and logical replication call
a consumer offset, and the recipe that makes one usable is at-least-once delivery plus a
reader that is safe to feed twice. One warning about the neighboring toolbox: CRDTs,
vector clocks, last-write-wins, and read repair all exist for concurrent conflicting
writers, and no stream here has one. Every stream has a single writer and a total order,
so none of that machinery applies, and the plain description is the stronger one: a
totally ordered log per stream, with views derived from it.

## Waiting for a reader: `waitFor`

A user sends a message, the write returns, and the next read has to show it. Every part
of that existed already, because the writer knows the `seq` it wrote and a reader's
position is queryable. What was missing was the join. `waitFor(stream, seq)` is that
join, and it sits on `Projection` in `packages/log`, so every reader built on the shared
machinery has it: audit, metrics, the client stream, diagnostics, and scores. It throws
when the projection stopped before reaching the position asked for, which is the one
thing a caller uses it to find out.

## Letting go of a conversation

`followConversation` follows a conversation's own stream and every run stream under it.
It keeps one discovery loop per conversation, which asks the driver about once a second
for streams that started since. Asking again for a conversation already followed looks
once and starts nothing new, so a host can call it on every request.

`unfollowConversation` lets go of one conversation and leaves the rest of the projection
running. It stops the discovery loop and closes every stream of that conversation the
projection follows. A fold already running finishes and writes its checkpoint. A
`waitFor` still waiting on one of those streams throws `ProjectionStoppedError`, because
nothing will fold it now. The checkpoints stay in the driver, so following the
conversation again picks up where the projection left off.

**An unfollowed conversation's checkpoints stand still, and that holds its deletion.**
Anything written to the conversation after the unfollow sits past the projection's
checkpoint until something follows it again. The deletion mark is such a write. It lands
on the conversation's own stream, and the gate below waits for every registered reader to
pass it. So a host that unfollows idle conversations follows one again before asking to
destroy it.

## Measuring lag

`readerLag` in `packages/log` reports a reader's position and how far it sits from the
end of the stream. It takes the driver, never the reader, because a reader that stopped
for good is exactly the case worth measuring. `watchReaderLag` in `packages/diagnostics`
publishes the number on an interval.

Lag answers "does this reader need attention." It does not answer "is an erasure late,"
because a reader can be thousands of records behind and healthy, or three behind and
stuck forever. The deletion deadline below carries that second question, and neither
number stands in for the other.

## The deletion gate

`destroyMarkedConversation` in `packages/conversation` runs the gate: it reads every
reader's checkpoint on every stream under the conversation and proceeds only when the
slowest has passed the end.

**The gate compares against a register of expected readers, never against whatever rows
the driver happens to hold.** `listCheckpoints` reports positions, and never who ought to
have one, so the register lives above the driver, as plain host configuration. A
registered reader with no row has processed nothing, counts as position 0, and holds
everything, which is the safe direction.

The register's rules:

- **It is a required argument, and an empty one has to be passed on purpose.** A host
  running no projections may destroy immediately, which is correct for it and
  catastrophic for a host that simply forgot to list its projections. The two look
  identical to any code that defaults, so there is no default.
- **Removing a reader is an edit to the register, and needs nothing from the driver.**
  Drop the name and its stale row stops counting, which is what retiring a projection
  means. Removal takes effect at once and does not stop the reader. It says only that
  destruction no longer waits for it.
- **A retired name must never be reused**, because its old row would let the reader that
  inherited the name resume from a place it never processed.
- **A reader that is still catching up is registered but excluded**, and each entry says
  which it is. This exists for the rebuild shape below: a fresh copy starts at 0 and
  would otherwise hold every pending deletion for as long as the rebuild takes. It starts
  gating in the same step reads move across to it.

**The deadline, `overdueAfterMs`, renames the outcome and does nothing else.** Past it,
the call returns `readers-overdue` instead of `readers-behind`, carrying when the mark
landed, how long it has waited, and the readers holding the gate. Nothing is destroyed
and no reader is skipped, because destroying a conversation a gating reader never
processed leaves a hole the log can no longer fill: the records it would be rebuilt from
are the ones being destroyed. Whether that trade is ever acceptable depends on what the
reader is for and what the host has promised, and the framework knows neither. Letting
the deletion through is therefore the removal edit above, made by a person, which is why
the overdue outcome names the readers. A force flag beside it would give one decision two
owners. We measured the deadline from the mark, never from the reader's lag, because the
real question is "how long may an erasure take," and that clock started when the
conversation was marked. The mark already carries the moment on its envelope.

An unset deadline means never overdue, which is the opposite of the register's
no-default rule. The two differ by what silence costs: an unset deadline just keeps
reporting `readers-behind`, while an unset register would destroy a conversation nothing
had read.

Two operational limits, worth knowing before an incident. Overdue is returned, never
announced: `destroyMarkedConversation` is something a host calls, with no schedule of its
own, so the host raises its own alarm on the outcome. And it only reaches a host that
comes back to ask. `findMarkedConversations` covers the forgotten half: it walks a tenant
in id order and reports every deletion mark still standing, with how long each has
waited, so a host willing to look can find what it forgot. (The id ordering exists for
exactly this walk: under the recency ordering, a frozen conversation sinks as its wait
grows, so the deletions most overdue were the ones a sweep could not reach.)

## Rebuilding a projection

A client that has seen an event must never stop seeing it, which is why rewinding a
checkpoint in place is the wrong way to rebuild. A projection rewound to 0 serves less
and less data for the length of the rebuild, so a user watching a conversation sees it
empty and slowly refill, and the deletion gate drops to the floor with it.

The right shape: build the new version under a second reader name, let it catch up, then
move reads across in one step, and never rewind something being read from. The register's
catching-up flag exists for this, so the fresh copy does not pin the gate while it fills.

One limit falls out, and it is the honest price of real deletion: **a projection cannot
be rebuilt from the log across a destruction.** A reader promoted after a conversation
was destroyed has a hole where that conversation was, and no replay will fill it. For
audit, that means the existing store's rows are the only copy of what a destroyed
conversation did, and a widened filter re-run recovers only what the log still holds.
This is not a flaw in the rebuild. It is destruction working, and the reason destruction
waits for readers in the first place.
