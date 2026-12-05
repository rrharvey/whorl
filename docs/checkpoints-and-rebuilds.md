# Checkpoints and rebuilds

Read this page if you write a projection, run one in production, or need to know why a
deletion is waiting. Whorl records every event in a log, an ordered list of events kept
on disk. A projection is a view built from the log, the way a checked-out working tree in
git is a copy you can delete and rebuild from the commit history. Audit, metrics and eval scores are projections that save their place in the log. Each one reads the log at its own pace.

A checkpoint is a projection's saved bookmark. It says "this reader has handled this
stream up to this position." The storage driver saves the bookmarks, and two things
depend on them:

- **Restarts.** A restarted projection carries on from its bookmark. It does not replay
  everything from the start, which can be the difference between a second and an hour.
- **Deletion.** Whorl destroys a conversation only after every registered reader's
  bookmark has passed everything being deleted. No reader is left with a hole it can
  never fill.

Every projection accepts one deal. Whorl may hand a reader the same event twice, but it
never skips an event that was written. So every reader must be safe to feed the same
event twice. In return, no reader ever has a silent gap. Adding a cost to a running
total twice fails that test. Writing a row keyed by the event's id passes it.

The driver methods behind this page are in [`storage.md`](./storage.md).

## What a checkpoint is

A checkpoint holds three things: a reader name, a stream, and a `seq`. A stream is one ordered list of events inside the log. Each conversation has its own stream, and so does each run, Whorl's work on one turn of the conversation. `seq` is an event's
position in its stream, counting from 1. A checkpoint holds no other data. Each reader
owns its own output and makes that output durable itself.

`loadCheckpoint` returns where a reader left off. It returns 0 when the reader has never
saved a checkpoint. An empty stream also reports 0 as its end. A new reader and an empty
stream therefore both start reading at 1.

**A checkpoint records how far a reader has read. It does not record how far the reader
found something to write.** A reader that handles a stream and finds nothing it cares
about still moves its checkpoint to the end. The deletion gate depends on this
completely. Most run streams hold nothing in audit's scope. If audit moved its
checkpoint only when it wrote something, it would sit at 0 on those streams forever.
Then no conversation without a tool call could ever be destroyed. The projections Whorl
ships behave this way, and any reader added to the register below must too.

## Save the output first, then the checkpoint

One ordering rule matters most. Make the projection's own output durable, then move the
checkpoint. Never do it the other way round. Deletion destroys records once every reader
has passed them. A checkpoint that runs ahead of the work it claims would let deletion
destroy data nobody ever read.

Nothing enforces this order. The driver cannot enforce it, because it has no idea what a
reader writes or where. It saves the number it is handed. That is why the rule is
written down.

**The two writes are separate, so a crash can land between them.** The output is on
disk, but the checkpoint still names the position before it. After the restart, the reader
handles those events a second time. We made this trade on purpose. A reader can be built
to handle duplicates. A hole in an audit trail is a problem nobody can fix, because
nothing knows it is there.

### Closing the gap with one transaction

The SQL drivers can close that gap. A projection that relies on this cannot move to a
driver without it.

- **SQLite.** Every stream lives in one SQLite file. A reader whose own output lives in
  that file can write its rows and its checkpoint in one transaction, and then there is
  no gap to survive. It cannot call `saveCheckpoint` to do it, because that method opens
  its own transaction and SQLite refuses one inside another. The reader writes the
  `checkpoints` row itself through the connection the driver exposes.
  `packages/sqlite-stores` is that reader for the projections Whorl ships. It sits above
  the driver and above the projection packages. Writing the row itself is the one job
  that needs to know both the record shapes and the driver's tables. It reads the
  driver's `PRAGMA user_version` and refuses a schema it has not been checked against. A
  change to the driver's tables is then a loud error there, never a silent break.
- **Postgres.** The Postgres driver offers the same thing more directly. It exports
  `saveCheckpointWith`, which writes the checkpoint row through a connection the caller
  already holds inside its own transaction. `packages/postgres-stores` uses it. Those
  stores therefore never write the driver's tables themselves and have no driver version
  to check.
- **Other stores.** A driver backed by S3 could never offer this. A projection that
  depends on the one transaction therefore depends on SQLite or Postgres.

### Two smaller rules

- **A checkpoint may move backwards.** The driver allows it, because it cannot tell a
  rebuild from a mistake. The rebuild section below explains why you should never do it
  to a reader that something is reading from.
- **Checkpoints take no epoch.** An epoch is the number that lets a new writer take over
  a stream. When it does, the old writer's next write is rejected. A reader does not own
  the stream, and a new writer does not change where a reader has read to. Two processes
  that share one reader name will overwrite each other's checkpoints. A reader name must
  therefore identify one reader and stay the same across its restarts.

None of this is new. Kafka calls a checkpoint a consumer offset, and Postgres logical
replication tracks the same thing. The recipe that makes it work is the same too: deliver
each event at least once, and make the reader safe to feed twice. Tools built for many
writers that conflict, such as CRDTs, vector clocks, last-write-wins and read repair, do
not apply here. Every stream has a single writer and one fixed order. The accurate description is the plain one. Each stream is one ordered log, and views are built from it.

## Waiting for a reader: `waitFor`

A user sends a message, the write returns, and the next read has to show the message.
The writer knows the `seq` it wrote, and anyone can look up a reader's position. Whorl
joins the two with `waitFor(stream, seq)`, which waits until the projection has read
that far. It sits on `Projection` in `packages/log`. Every reader built on the shared
machinery therefore has it: audit, metrics and scores.
It throws when the projection stopped before reaching the position. That is the one
thing a caller uses it to find out.

## Letting go of a conversation

`followConversation` tells a projection to read a conversation's own stream and every run
stream under it. It keeps one discovery loop per conversation, which asks the driver
about once a second for streams that started since. A second call for a conversation the
projection already follows looks once and starts nothing new. A host can therefore call
it on every request.

`unfollowConversation` lets go of one conversation and leaves the rest of the projection
running. It stops the discovery loop and closes every stream of that conversation that
the projection reads.

- A fold, the function a projection runs over new events, finishes if it is already running and writes its
  checkpoint.
- A `waitFor` still waiting on one of those streams throws `ProjectionStoppedError`,
  because nothing will read that stream now.
- The checkpoints stay in the driver. Following the conversation again picks up where the
  projection left off.

**An unfollowed conversation's checkpoints stand still, and that holds up its
deletion.** Anything written to the conversation after the unfollow sits past the
projection's checkpoint until something follows it again. The deletion mark is such a
write. It lands on the conversation's own stream, and the deletion gate waits for every
registered reader to pass it. A host that unfollows idle conversations must therefore
follow one again before it asks to destroy it.

## Measuring lag

`readerLag` in `packages/log` reports a reader's position and how far it is from the end
of the stream. It takes the driver, never the reader. A reader that stopped for good is
exactly the case worth measuring, and a stopped reader cannot answer for itself.
`watchReaderLag` in `packages/diagnostics` checks every reader on every stream on an interval, once a minute by default. It reports a fault for each reader whose lag is above a threshold, which defaults to 0.

Lag tells you whether a reader needs attention. It does not tell you whether an erasure is late. A reader can be thousands of records behind and healthy, or three behind and
stuck forever. The deletion deadline below answers the second question. Neither number
stands in for the other.

## The deletion gate

`destroyMarkedConversation` in `packages/conversation` runs the gate. It reads every
reader's checkpoint on every stream under the conversation. It destroys the
conversation only when the slowest reader has passed the end.

**The gate compares against a register of expected readers.** It never trusts whatever
checkpoint rows the driver happens to hold. `listCheckpoints` reports positions, but it
cannot say who ought to have one. The register therefore lives above the driver, as
plain host configuration. A registered reader with no row has read nothing. The gate
counts it as position 0, and it holds up every deletion. That is the safe direction.

The register's rules:

- **It is a required argument, and a host must pass an empty one on purpose.** A host
  that runs no projections may destroy at once, which is correct for it. For a host that
  forgot to list its projections, the same call would be a disaster. Code that fills in
  a default cannot tell the two apart, so there is no default.
- **To retire a reader, remove it from the register.** The driver needs no change. Its
  old row stops counting at once. Removal does not stop the reader. It only means
  deletion stops waiting for it.
- **Register only readers that save checkpoints.** Diagnostics and the client stream keep no checkpoint. A registered reader with no checkpoint counts as position 0, so registering one of them would hold up every deletion in the tenant.
- **Never reuse a retired name.** Its old row would let the new reader with that name
  resume from a place it never read.
- **A reader that is still catching up is registered but excluded**, and each entry says
  which it is. The rebuild section below needs this. A fresh copy starts at 0 and would
  otherwise hold every waiting deletion for as long as the rebuild takes. It starts
  holding deletions in the same step that reads move over to it.

### The deadline: `overdueAfterMs`

A host may set a deadline for each deletion. Past the deadline, the call returns
`readers-overdue` in place of `readers-behind`. The result carries when the mark landed,
how long it has waited, and which readers are holding the gate. The deadline changes the
name of the outcome and nothing else. Whorl destroys nothing and skips no reader.

Whorl does not skip a reader because of what it would cost. If Whorl destroyed a
conversation that a gating reader never read, that reader would be left with a hole the log
cannot fill. The records it would rebuild from are the ones being destroyed. Whether
that trade is ever worth it depends on what the reader is for and what the host has
promised. Whorl knows neither. Letting the deletion through is therefore a person's decision. That person removes the reader from the register, as described above. That is why the overdue
outcome names the readers. A force flag beside it would give one decision two owners.

We measured the deadline from the mark, never from the reader's lag. The real question
is "how long may a deletion take," and that clock started when the conversation was
marked. The mark's envelope, the wrapper every event shares, already carries the moment.

With no deadline set, a deletion is never overdue. That is the opposite of the register's
no-default rule. The two differ in what silence costs. A missing deadline just keeps
reporting `readers-behind`. A missing register would destroy a conversation nothing had
read.

### Two limits to know before an incident

- **Whorl returns the overdue outcome. It never announces it.**
  `destroyMarkedConversation` runs only when a host calls it, and it has no schedule of
  its own. The host raises its own alarm on the outcome.
- **The outcome reaches only a host that comes back to ask.**
  `findMarkedConversations` finds the deletions a host forgot. It walks a tenant's
  conversations in id order and finds every deletion mark still standing. It returns them with how long each has waited, longest wait first. A tenant is one of the host's customers, kept apart from the
  others. The walk uses id order on purpose. In order of recent activity, a stuck
  conversation sinks further down the longer it waits, and the most overdue deletions
  were the ones a sweep could not reach.

## Rebuilding a projection

A client that has seen an event must never stop seeing it. That rules out rebuilding by
moving a checkpoint back in place. A projection moved back to 0 serves less and less
data while it rebuilds. A user watching a conversation would see it go empty and slowly
fill again, and the deletion gate would drop to 0 along with it.

Rebuild this way instead:

1. Build the new version under a second reader name, registered as catching up.
2. Let it catch up.
3. Move reads over to it in one step.

Never move back a reader that something is reading from. The register's catching-up flag
exists for this, so the fresh copy does not hold up deletions while it fills.

This shape has one limit, and it is the price of real deletion. **You cannot rebuild a projection from the log across a destruction.** A reader promoted after a conversation was
destroyed has a hole where that conversation was, and no replay will fill it. For audit,
the existing store's rows are the only copy of what a destroyed conversation did. Re-running
a wider audit filter recovers only what the log still holds. The rebuild is not at fault. Destruction is working, and this is why destruction waits for readers in the first place.
