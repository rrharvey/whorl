# Surviving a crash

Four things go wrong in real deployments: the process crashes mid-turn, a stalled old
process wakes up and writes again, a user closes the tab while a tool waits on them, and
two tabs race to move the same conversation. This page is the rulebook for all four.

The promises, up front. The durable log never has holes: an event reaches disk only after
everything before it has. A crash loses at most the tail of the current step, and never
the record of an effect, because the loop waits for the disk before any tool that changes
the world runs, and before any message the user already saw is trusted. Streaming text is
allowed to drop entirely, because every transient event repeats itself: whatever it says
turns up again in a later durable event, so nothing downstream of the log can lose
information.

Recovery needs no memory of the crashed process. A resumed process reads its position,
its pending tool calls, and its next sequence number from the log itself. Suspension,
where a run pauses waiting on a client-side tool, uses the same mechanism, so waiting for
a human and recovering from a crash are one code path. A stalled old writer gets stopped
by the storage layer: reopening a stream takes over the writer slot, and the old
process's next write is rejected. And races on the conversation head lose cleanly: the
stale command is rejected with the actual head attached.

## Durable and transient

Two kinds of events run side by side. Durable events are stable and low volume. Transient
events are token deltas and partial tool arguments. One rule makes the split work:

> Every transient event is redundant. Anything a transient event conveys must appear in a
> later durable event.

The rule covers timing as well as content. A timing fact only the transient channel
witnessed, like when the first token arrived, gets restated on a durable event
(`model.response.completed` carries `firstTokenAt` and `lastTokenAt` for exactly this
reason).

The rule pays for three things at once. Merging and dropping deltas becomes legal with no
case analysis. Reconnecting clients only need durable events replayed, which is a far
smaller set than every token delta. And audit and the conversation never subscribe to
transient events, so their failure handling never involves high-volume traffic. It also
means the conversation store builds state from `message.appended` alone, never by
accumulating deltas.

Transport follows durability. Durable events go through the log, where the single writer
assigns `seq`, and every reader reads from the log. Transient events skip the log on a
separate channel to the client, and optionally to diagnostics. **A transient event never
takes a `seq` number.** That one choice makes two properties true at once: the durable
log has no gaps, because nothing droppable ever took a number, and a resumed process can
recover the sequence from the durable tail, because the tail holds every number ever
issued.

### How deltas stay in order without `seq`

Every delta payload carries `anchorId`, naming the model request or tool call being
streamed, and `deltaIndex`, counted from 0 per anchor with no gaps as emitted. A consumer
that sees a gap is seeing merged or dropped deltas, which is legal.

For a model response, the anchor is the `model.request.started` event's `id`. For output
streamed by a running tool, it is the `tool.call.started` event's `id`.
`tool.arguments.delta` is the exception and anchors on `model.request.started` like the
rest of the response, because the arguments arrive while the model is still answering,
before the call has even been requested. The envelope's `toolCallId` says which call they
belong to. `model.output.delta` and `model.reasoning.delta` share one counter under their
anchor, because they are two kinds of output from one request, and a reader that wants
their relative order gets it for free. Two counters would leave a reader unable to tell
whether a reasoning delta arrived before or after the text beside it.

Transient events have no ordering across anchors on purpose. Durable events establish
which response follows which. Local-only ordering makes the transient channel useless for
building state, which is the point.

### Eager echoes

A durable event may also be emitted on the transient channel the moment it is created,
before its durable write, with the same `id` and payload. Consumers already drop
duplicate ids, so an echo costs clients nothing new. Echoes exist so "step started"
reaches the screen immediately instead of after the batch flush.

**An echo is not yet a fact.** A crash after the echo and before the flush orphans it:
the client heard about an event the durable log never recorded, and the resumed run may
redo that work differently or not at all. Only the durable copy is a fact. Clients may
render on echoes, and they must reconcile on reconnect, exactly as they already must for
dropped deltas.

Which events get echoed is the emitter's policy, not schema: likely `run.started`,
`step.started`, and `tool.call.started`. Completions coincide with step-boundary flushes
anyway. An echo buys little for an effectful `tool.call.started`, which reaches disk
synchronously regardless, and echoes are no argument for relaxing that wait.

## Interruption: partial output becomes a fact

A cancelled run or a failed response has shown the user tokens that would otherwise land
in no durable event. This is the one case where transient events stop being redundant,
and the log and the user's screen would disagree about what was seen. The repair: the
terminating event, `run.cancelled` or `model.response.failed`, carries the partial output
as content parts, plus any partial reasoning the provider makes available, plus the count
of deltas emitted, so a client can check how much of the output it displayed by
arithmetic instead of guesswork. The size is bounded by one response, never by run
length.

**The partial output also becomes a tree node, marked `interrupted`.** Two arguments
force it. "Continue where you stopped" is a normal user move, and content living only on
an event cannot be assembled into a prompt. And the conversation store builds state from
`message.appended` alone, so an event-only home would make it read `run.cancelled` too.
The node is excluded from what the model sees by default, a declared assembly policy can
include it, and the copy on the event stays either way, so the record of what the user
saw does not depend on the tree keeping the node.

One neighbor of this rule: some providers require a signed reasoning block to continue a
turn. For those providers the block is conversation state, riding `message.appended` as a
provider-bound part, and `model.reasoning.delta` is redundant with it. A host may keep a
retention setting for the human-readable copy of reasoning, applied only after a turn
completes and never to the signed block while its node exists. Using it downgrades
`contextIntegrity` for those steps, because the exact provider payload can no longer be
rebuilt.

## What a crash may lose

### What a step is

A step begins when the loop starts assembling context. It ends when the loop begins the
next assembly, or the run completes, fails, cancels, or suspends. One assembly, one model
exchange, and all the tool activity that response demanded. The definition is pinned down
here because the crash promise hangs on it: "a crash loses at most the current step"
means nothing until "step" means one exact thing.

### The three durability tiers

**Tier 1 reaches disk synchronously, with no exceptions.** Seven cases. Each one is a write
the loop flushes and waits on before proceeding (an fsync: the call that makes the
operating system put buffered bytes on the physical disk).

- `tool.call.started` for an effectful tool, before the tool executes. A lost intent
  record means an effect happened with no evidence it was attempted, and the idempotency
  reconciliation below never triggers.
- `model.request.started`, before the request goes out. A request is spend the provider
  may bill whether or not anyone is left to read the answer. A request with no durable
  record is spend no meter can ever count, so a host's recovery has to be able to find
  it. [`metrics.md`](./metrics.md#three-corrections-the-build-made) covers how recovery
  closes one.
- Any suspending `tool.call.started`, whatever its effectfulness declaration. Handing
  work to a client is an effect on the world: a browser tab now holds work the log must
  know exists, or resume cannot reconcile the result that comes back.
- A completed model response's `message.appended`, at response completion. The response
  is a paid-for fact the user already read, and a crash that lost it would make resume
  generate a different answer to replace one the user saw.
- Everything through `run.paused`, before the process may exit. "Resume reads its
  position from the log" is only true if the position is in the log.
- The signed reasoning block, where the provider requires one, before `run.paused`. A
  suspended turn without its block cannot resume.
- Every conversation-scoped event. These happen at human speed and act like effects, so
  one fsync per user action costs nothing, and losing "the user approved this" to a crash
  is unacceptable.

**Tier 2 batches at step boundaries.** Every other durable event may buffer within a step
and flush together at its end: one fsync per step, beside the one before the request. A crash loses at most the current
step's tail, and resume redoes only work with no external consequences. The tier-1 list
is what makes that true instead of approximately true.

A tool that writes slots shows how far the tail reaches. A run-scope write buffers with
the rest of the step. A conversation-scope write is tier 1, but it lands after the tool's
result node. A crash between the two loses the write, and the run with it, because resume
does not finish a crashed step. The next turn starts from what the log holds.

**Tier 3 never touches the log.** Transient events, covered above.

The rule the tiers add up to: the durable log may lag reality by at most the current
step, except at effect boundaries, where it may not lag at all. Losing a step of pure
work is a nuisance. Losing an effect record is corruption.

### Flushes preserve order

Reaching a synchronous write does not write one event by itself. It flushes the buffer
through that event, in order, and waits. So the log on disk is always a gapless prefix of
the event sequence: no event is durable while an earlier one is not, and a crash can
never yield an intent record whose causal history is missing. This is the same
write-ahead discipline databases use. One ordered buffer, one primitive ("flush through
seq N and wait"), and the whole durability policy is just where that primitive gets
called.

`seq` assignment is recoverable from the durable tail for the same reason: a resumed
process continues the sequence by reading the log, never from process memory, and since
transient events never consumed numbers, the tail holds every number ever issued.

### One writer per stream, enforced

The gapless-prefix property holds per writer, and this system will eventually run two: a
run pauses, the process stalls, a new process resumes, and the old one wakes up still
holding its handle. Both would read the same durable tail and continue from the same
`seq`.

So opening a stream for writing mints an epoch, a number that only goes up, recorded
durably in the stream. Every append and flush carries it, and the driver rejects any
write under an older epoch. Resume takes a fresh epoch before its first append, so the
stalled process's next write fails and it halts. The second writer wins, always.

The epoch bounds duplicate appends and sequence corruption. It does not bound duplicate
effects: a stalled process that already passed its intent write before stalling is the
idempotency key's problem ([`event-types.md`](./event-types.md), under
`tool.call.started`). The two compose, and neither substitutes for the other. The
conformance kit carries the scenario: two live handles, interleaved writes, asserting
that the older epoch's writes are rejected and the surviving epoch's log has no gaps.

### Each run flushes for itself

Each run has its own stream and its own `seq` space, including each sub-agent run, so
flush discipline is per run and no run's durability waits on a sibling. The alternative,
one shared counter across concurrent sub-agents, would serialize every effect-boundary
fsync across all of them, making parallel agents run single-file at exactly the moments
that matter. A flat merged sequence would also record a fiction: a total order over
genuinely concurrent events. Per-run order, plus spawn and completion events, plus
`causedBy`, records exactly what is true.

## Suspension and resume

A client-side tool suspends the run: `tool.call.requested`, then `tool.call.started`,
then `run.paused`, and the process may exit. Resuming needs two things, the current path
pointer and the pending call id, and both are readable from the log. There is no
in-memory continuation. Suspension and crash-resume are one mechanism, not two, which is
why the tier-1 list flushes everything through `run.paused` before the process exits.

Three rules finish the picture:

1. **Resume is a submission, never a check-then-act.** Resume proposes "continue from
   node X" through the same expected-head mechanism as every other command that touches
   the head (below). If the user forked the conversation while the run was suspended, the
   pointer has moved, the submission is rejected with the actual head, and the arriving
   tool result is surfaced as belonging to an abandoned branch.
2. **Suspensions expire**, through `tool.call.expired`, because otherwise runs accumulate
   forever waiting on tabs that closed. The deadline has three layers: a framework
   fallback, under a host default set in run config, under a per-tool
   `suspensionTimeoutMs` on the declaration, which wins. Three layers because the two
   ends want different things: a host wants one number it can reason about, and a confirm
   dialog and a human approval that waits for someone to come back from lunch do not want
   the same deadline.
3. **Resume reconciles, and re-executes only what is safe.** A dangling intent record
   resolves through the `idempotencyKey`: retry with the same key where the tool honors
   it, unknown-outcome surfacing where it does not.

## Races on the head

Two tabs, a human takeover, a suspended run resuming while the user rewinds: all of these
are races on the current-path pointer, and without a rule, who wins is whatever the code
accidentally does.

The rule: **every inbound command that moves the pointer or appends at it carries
`expectedHeadNodeId`.** The conversation writer compares atomically, applies on a match,
and on a mismatch rejects and returns the actual head. The losing client learns it was
stale immediately and refreshes, instead of silently landing a message on a branch the
user just abandoned. There are no locks, so a dead tab can freeze nothing, and there is
no merging. The comparison is atomic for free, because each conversation already has a
single writer.

Sends carry the field too, because "append a message" in a forked-away tab is a pointer
question: append where? In practice the field is almost always right and nobody notices
it exists. It only speaks when it would have prevented a mess.

A stale-head rejection returns to the caller as a value and is never written to the log.
Defining a "command rejected" event is a bigger decision than it sounds, better made once
there is an audit consumer that would actually read it. The field itself is
client-visible API, which is why it was settled early: adding a required field to a
shipped command set breaks every client.
