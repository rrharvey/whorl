# Surviving a crash

Read this page if you run Whorl in production or write a storage driver. Whorl records
every event in a log, an ordered list of events kept on disk. Four things can go wrong:

- The process crashes partway through a turn, one user message and the agent's reply.
- A stalled old process wakes up and tries to write again.
- A user closes the browser tab while a tool waits on them.
- Two tabs try to move the same conversation at the same time.

Whorl makes four promises. The log never has holes, because an event reaches disk only
after every event before it. A crash loses at most what the run wrote since its last
flush to disk, which happens at least once per step, before each call to the model. A crash never loses the record of a tool
that changed something outside Whorl, because the loop waits for the disk before such a
tool runs. Streamed text may be lost freely, because a later event in the log repeats
every fact it carries.

A process that resumes after a crash reads its position from the log and needs nothing
from the crashed process. A run that pauses to wait on the browser resumes the same way.
When a stalled process wakes up, the new writer has already taken over, and the old
writer's next write is rejected. When two tabs race, the tab that is behind gets its command rejected.

## Durable and transient events

Whorl sends two kinds of events:

- **Durable events** go into the log. They are stable, and there are few of them per
  step.
- **Transient events** go only to listeners who are connected right now. They are the
  pieces of text the model streams, called deltas, and partial tool arguments. There are
  many of them.

One rule makes the split work:

> Every transient event is redundant. Anything a transient event conveys must appear in a
> later durable event.

The rule covers timing as well as content. Some timing facts are seen only on the
transient channel, such as when the first token arrived. A durable event repeats them.
The `model.response.completed` event carries `firstTokenAt` and `lastTokenAt` for this
reason.

The rule pays for three things:

- Whorl may merge or drop deltas with no special cases.
- A client that reconnects needs only the durable events replayed. That is far fewer than
  every delta.
- Audit and the conversation store never listen to transient events. Their error
  handling never has to cope with high-volume traffic.

The rule also means the conversation store builds its state from `message.appended`
alone. It never adds up deltas.

Each kind of event travels its own way. A durable event goes into the log, and one
writer numbers it with `seq`, a counter that goes up by one per event. Every reader reads
from the log. A transient event skips the log and goes on a separate channel to the
client, and to diagnostics if the host asks. **A transient event never takes a `seq`
number.** That one choice makes two things true. The log has no gaps, because nothing
that could be dropped ever took a number. And a resumed process can find the next number
by reading the end of the log, because the log holds every number ever given out.

How transient events stay in order, and what happens to text the user saw before a
response stopped, are on
[`streaming-and-interruption.md`](./streaming-and-interruption.md).

## What a crash may lose

### What a step is

A run is Whorl's work on one turn, and it may pause and resume. A step begins when the
loop starts building a request for the model. It ends when the loop starts building the
next one, or when the run completes, fails or pauses. A step holds one request, one model
response, and all the tool calls that response asked for.

### The three durability tiers

Whorl writes events to disk at three levels of urgency. A flush writes buffered events
and waits for the operating system to confirm they are on the physical disk. The call
that does the waiting is called fsync.

**Tier 1: written at once, with no exceptions.** The loop flushes each of these events
and waits before it goes on:

- `tool.call.started` for a tool that changes something outside Whorl, before the tool
  runs. A tool declares this with `effectful: true`. If this record were lost, an effect
  could happen with no evidence that anyone tried it. Resume would then never
  find the call, and could not report it, as described under "Suspension and resume".
- `model.request.started`, before the request goes out. The provider may bill a request
  whether or not anyone is left to read the answer. A request with no record is spending
  that no meter can count, so a host's recovery has to be able to find it.
  [`metrics.md`](./metrics.md#suspended-cancelled-and-abandoned-runs) covers how recovery
  closes one.
- `tool.call.started` for any tool that pauses the run, whether or not it declares
  itself effectful. Handing work to a client changes the world. A browser tab now holds
  work the log must know about, or resume cannot match up the result that comes back.
- `message.appended` for a completed model response, when the response completes. The
  response is paid for and the user has already read it. If a crash lost it, resume
  would write a different answer to replace one the user saw.
- Everything up to `run.paused`, before the process may exit. Resume reads its position
  from the log, and that is only true if the position is in the log.
- The signed reasoning block, for providers that require one. It travels on the model
  response's `message.appended`, which is flushed before any tool runs. It is therefore
  on disk before `run.paused`. A paused turn without its block cannot resume.
- `run.completed` and `run.failed`, when the run ends.
- `context.compacted`, when a summary replaces old messages.
- Every conversation-scoped event, meaning an event on the conversation's own stream
  with no run, such as a new branch or a moved path. These happen at human speed and act
  like effects. One fsync per user action costs nothing.

**Tier 2: written with the next flush.** Every other durable event on a run's stream
waits in a buffer. Whorl writes no extra flush at the end of a step. The buffer reaches
disk with the next tier 1 flush. In a normal step, that is the flush before the next
model request, or the flush when the run ends. A step's last events, such as the result
of a tool that changes nothing, therefore wait until the next step's request. A crash
loses what is still in the buffer. Every effect was flushed before it happened, so the
lost events describe only work with no effect outside Whorl.

A tool that writes a slot shows how far the lost end reaches. A slot is a named piece of
host state that the model sees. A write to a slot that lasts for the run waits in the
buffer with the rest of the step. A write to a slot that lasts for the whole
conversation is tier 1, but it lands after the tool's result message. If the process
crashes between the two, the write is lost, and the rest of the run with it. Resume does
not finish a step that crashed. The next turn starts from what the log holds.

**Tier 3: never written.** Transient events, covered above.

Put together, the tiers say this. The log may fall behind reality by the events since
the last flush. At an effect, the log may not fall behind at all. Losing a step of work with no
outside effect is a nuisance. Losing the record of an effect corrupts the history.

### Flushes keep order

A tier 1 event does not reach disk on its own. Whorl flushes the whole buffer up to and
including that event, in order, and then waits. The log on disk is therefore always a gapless prefix of the events. No event is on disk while one before it is missing. A
crash can never leave the record of a tool call without the events that led to it.
Databases use the same rule, called write-ahead logging. Whorl has one ordered buffer
and one operation, "flush through `seq` N and wait". The whole durability policy is a
list of where that operation is called.

A resumed process finds the next `seq` for the same reason. It reads the end of the log,
never its own memory. Transient events never used up numbers, so the log holds every
number ever given out.

### One writer per stream, enforced

Each run writes its events to its own stream, a separate ordered list inside the log. The
promise of no gaps holds for one writer at a time. Whorl will sometimes have two. A run
pauses, its process stalls, and a new process resumes the run. Then the old process
wakes up still holding its handle on the stream. Both would read the same end of the log
and carry on from the same `seq`.

Whorl stops this with an epoch, a number that only goes up and is saved with the stream.
Opening a stream for writing creates a new epoch. Every write carries it, and the storage
driver rejects any write with an older epoch. Resume takes a new epoch before its first
write. The stalled process's next write therefore fails, and it stops. The new writer
takes over, and the old writer's next write is rejected. The second writer wins, always.

The epoch prevents duplicate writes and broken numbering. It does not prevent a
duplicate effect. A stalled process may have written its `tool.call.started` and begun
the tool before it stalled. A tool guards against that case with its idempotency key, a value that is the same each time the same call runs
([`event-types.md`](./event-types.md), under `tool.call.started`). The epoch and the key
work together, and neither replaces the other. The conformance kit, the shared test
suite every storage driver must pass, tests this case. It opens two live handles,
interleaves their writes, and checks that the older epoch's writes are rejected and that
the newer epoch's log has no gaps.

### Each run flushes for itself

Each run has its own stream and its own `seq` numbers, and so does each child run. The run that writes a summary of old messages is one. A run's flushes therefore never wait on another run. We considered one shared counter for all runs working at once. Every fsync before an effect would then wait in one line
across all of them, and parallel agents would run one at a time at the moments that
matter most. One merged sequence would also record something false. It would claim a single order over events that really did happen at the same time. Each run's own order, plus `parentRunId` on a child run's `run.started`, plus `causedBy`, records exactly what is true.

## Suspension and resume

A tool that runs in the client, such as a confirm dialog in the browser, suspends the run.
Whorl writes `tool.call.requested`, then `tool.call.started`, then `run.paused`, and the
process may exit. To resume, Whorl needs two things: where the conversation stands, and
the id of the waiting call. It reads both from the log. Nothing is kept in memory.
Suspension and crash recovery are one mechanism. That is why tier 1 flushes everything
through `run.paused` before the process exits.

Three rules finish the picture:

1. **Resume is a request that can be refused.** It never checks the state and then
   acts on it. Resume asks to "continue from message X" with the same expected-head
   check as every other command (see the next section). Suppose the user forked the conversation while the run waited. The head has then moved, and the conversation writer rejects the tool result. The run then fails with the code `stale-head`.
2. **Suspensions expire.** Whorl writes `tool.call.expired` when one does. Without
   expiry, runs would pile up forever, waiting on tabs that closed. The deadline comes
   from three layers. A per-tool `suspensionTimeoutMs` on the tool's declaration wins
   over a host default set in the run config, which wins over a Whorl fallback. We
   used three layers because the two ends want different things. A host wants one number
   it can reason about. A confirm dialog and a human approval that waits for someone to
   come back from lunch need different deadlines.
3. **Recovery reports what happened, and runs nothing.** After a crash, `reconcile` reads a run's stream and lists each tool call that started but never finished. It labels each one from the declaration recorded on its `tool.call.started`:
   - `re-execute`: the tool changes nothing outside Whorl, so running it again is safe.
   - `retry`: the tool changes something and honors its `idempotencyKey`. Running it again with the same key takes effect only once.
   - `unknown-outcome`: the tool changes something and does not honor the key. Nobody can tell from the log whether the effect happened.

   Acting on the labels is up to the caller.

## Races on the head

The head is the message where the conversation's current branch ends. A new message is
added after it. Several things can try to move the head at once: two tabs, a person
taking over from the agent, or a paused run that resumes while the user rewinds. Without
a rule, the winner would be whatever the code happened to do.

The rule: **every command that moves the head or adds a message at it carries
`expectedHeadNodeId`.** The conversation writer compares that id with the real head in
one step. If they match, it applies the command. If they differ, it rejects the command
and returns the real head. The losing client learns at once that it was behind, and it
refreshes. It never quietly adds a message to a branch the user just left. Whorl takes
no locks, so a dead tab can block nothing. Whorl merges nothing either. The comparison
needs no extra work to be atomic, because each conversation already has a single writer.

Sending a message carries the field too. In a tab that is behind, "add a message" raises
the question of where to add it. In practice the expected head is almost always right,
and nobody notices the field. It matters only when it prevents a mess.

The conversation writer returns a stale-head rejection to the caller as a value. It never writes the rejection to the log as an event of its own. The HTTP host answers such a command with status 409 and the real head. When a run's own write is the one rejected, the run fails, and the log records that failure as `run.failed` with the code `stale-head`. An event for rejected commands is a bigger decision than it looks.
We left it out because no audit reader would read one yet. The field
itself is part of the client API. It is required from the start, because adding a required field
to commands that clients already use would break every client.
