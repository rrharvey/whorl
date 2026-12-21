# What is stored, and how it survives a crash

<!-- covers: packages/whorl/src/run/resume.ts packages/whorl/src/run/resume-turn.ts packages/whorl/src/run/abandon.ts packages/whorl/src/run/recover.ts packages/whorl/src/run/expire.ts packages/whorl/src/log/writer.ts packages/whorl/src/conversation/writer.ts -->

This is the fourth page of the reading path in [`start-here.md`](./start-here.md). Read it
to learn what Whorl writes to disk, when, and what a crash can and cannot lose. Whorl
records every [event](./glossary.md#event) in a [log](./glossary.md#log), an ordered list of events kept on disk. An event is one
fact, such as "the model answered" or "a tool started".

Whorl sends two kinds of event. Durable events go into the log. Transient events, such as
the pieces of text the model streams, go only to clients connected right now. Anything a
transient event says, a later durable event repeats, so losing transient events is
harmless.

Whorl makes four promises about the log:

- It never has holes. An event reaches disk only after every event before it.
- A crash loses at most what the [run](./glossary.md#run) wrote since its last [flush](./glossary.md#flush) to disk. Whorl flushes
  at least once per [step](./glossary.md#step), before each call to the model.
- A crash never loses the record of a tool that changes something outside Whorl. Whorl
  waits for the disk before such a tool runs.
- Only one process writes to a [stream](./glossary.md#stream) at a time. When a stalled process wakes up, a new
  writer has already taken over, and the old writer's next write is rejected.

A process that resumes a run reads its position from the log and needs nothing from the
process that crashed. A run that pauses to wait on the browser resumes the same way. When
two browser tabs race to change the same conversation, the one that is behind gets its
command rejected and learns the real state.

## Durable and transient events

```mermaid
flowchart LR
  loop[Run loop] -->|durable event| buffer[Ordered buffer]
  buffer -->|flush through seq N| log[(Log on disk)]
  log --> readers[Readers: conversation, audit, metrics, clients]
  loop -->|transient delta| live[Connected clients]
```

Durable events are few per step and stable. One [writer](./glossary.md#writer) numbers each with `seq`, and
every reader reads them from the log. Transient events are the many small pieces of
streamed text and tool arguments, called [deltas](./glossary.md#delta). They skip the log and never take a
`seq`. Nothing that might be dropped ever took a number, so the log has no gaps, and a
resumed process finds the next number by reading the end of the log.

Every transient fact appears again in a durable event. That covers timing too:
`model.response.completed` carries `firstTokenAt` and `lastTokenAt`, which only the
stream saw. So Whorl may drop deltas freely, a reconnecting client replays only durable
events, and the [conversation](./glossary.md#conversation) builds its messages from `message.appended` alone.
[Record 0003](./decisions/0003-streamed-text-stays-out-of-the-log.md) has the reasoning,
and [`streaming-and-interruption.md`](./streaming-and-interruption.md) covers the order
of deltas and text the user saw before a response stopped.

## When Whorl writes to disk

Whorl keeps one ordered buffer per stream and one operation: "flush through `seq` N and
wait". A flush writes everything up to N, in order. The log on disk is always an unbroken
run of events from the start, so a crash can never leave a tool call on disk without the
events that led to it. Databases use the same rule, called write-ahead logging.

### Flushed at once

The loop flushes and waits at each of these events:

- `tool.call.started` for a tool that changes something outside Whorl, before the tool
  runs. A tool declares this with `effectful: true`. Without this record, an effect could
  happen with no trace that anyone tried it.
  [Record 0006](./decisions/0006-record-intent-before-an-effect.md) explains the rule.
- `tool.call.started` for a tool that pauses the run to wait on the client. The client
  now holds work the log must know about.
- `model.request.started`, before the request goes out. The provider may bill a request
  nobody reads, and a [host](./glossary.md#host)'s recovery must be able to find it.
  [`metrics.md`](./metrics.md#paused-cancelled-and-abandoned-runs) covers recovery.
- `message.appended` for a completed model response. The user has read it, so a crash
  must not let resume write a different answer.
- Everything through `run.paused`, before the process may exit.
- `run.completed`, `run.failed` and `context.compacted`.
- Every event on the conversation's own stream, such as a new branch. These happen at
  human speed, so one flush per user action costs nothing.

### Flushed with the next flush

Every other durable event on a run's stream waits in the buffer until the next flush
above, usually the one before the next model request. A crash loses what is still in
the buffer. Every effect was flushed before it happened, so the lost events describe only
work with no outside effect. Resume does not finish a step that crashed. The next turn
starts from what the log holds.

### Never written

Transient events never reach the log.

## One writer per stream

A run pauses, its process stalls, and a new process resumes the run. If the old process
then wakes up, both would write to the same stream from the same `seq`. Whorl stops this
with an [epoch](./glossary.md#epoch), a number saved with the stream. Opening a stream gives the new writer a
higher epoch, and the storage driver rejects any write with an older one. The new writer
takes over and the old writer's next write is rejected.
[Record 0002](./decisions/0002-one-writer-per-stream.md) covers the choice, and
[`storage.md`](./storage.md#only-one-writer-per-stream) covers the driver's side.

The epoch stops duplicate writes. It does not stop a duplicate effect: a stalled process
may have started a tool before it stalled. A tool guards against that with its
[idempotency key](./glossary.md#idempotency-key), a value that stays the same each time the same call runs.

Each run, including each sub-agent run, has its own stream and its own `seq` numbers. One
run's flushes never wait on another's, so sub-agents running side by side stay side by
side. [Record 0027](./decisions/0027-each-run-has-its-own-sequence.md) covers the shared
counter that lost.

## Pausing and resuming a run

A tool that runs in the client, such as a confirm dialog, pauses the run. Whorl writes
`tool.call.requested`, `tool.call.started` and `run.paused`, flushes them, and the
process may exit. A call that waits for a person's
[approval](./approving-tool-calls.md) pauses the same way, with no `tool.call.started`,
because nothing has started yet. On resume, the calls the step asked for after the paused
one run before the next step, and any of them may pause the run again. To resume, Whorl reads where the conversation stands and which call is
waiting from the log. Pausing and crash recovery are one mechanism.

A resumed run also keeps what a [guardrail](./glossary.md#guardrail)'s retry left. It counts each check's
retries from the `guardrail.evaluated` events, and it reads the notes in force from the
paused step's `context.assembled`, so the next request carries the same notes as a run
that never paused.

- **Resume can be refused.** It sends its tool result with the same expected-head check
  as every other command, described below. If the user forked the conversation while the
  run waited, the conversation rejects the result, and the run fails with `stale-head`.
- **A pause expires.** Whorl writes `tool.call.expired` when one does. The deadline is a
  tool's own `suspensionTimeoutMs` if it sets one, else the host's
  `defaultSuspensionTimeoutMs`, else one hour. A confirm dialog and a human approval need
  different deadlines, and a host wants one default.

## Recovering after a crash

A run whose process died has no ending in the log, so it reads as running for good. A
host calls `recoverRuns` for a conversation when it starts, after opening the
conversation's writer and before running a turn there. `whorl-dev` does this the first
time it opens each conversation. Recovery finds every run that never ended and is not
paused, writes `run.recovered` on it, and then ends it or carries it on.

Each call that started and never finished gets a label from the tool's recorded
declaration, which `reconcile` also reports:

- `re-execute`: the tool changes nothing outside Whorl, so running it again is safe.
- `retry`: the tool honors its idempotency key, so a retry takes effect once.
- `unknown-outcome`: nobody can tell from the log whether the effect happened.

### Ending the run, the default

- A request still open gets `model.request.abandoned`, so
  [metrics](./metrics.md#paused-cancelled-and-abandoned-runs) counts its spend.
- Each unfinished call gets `tool.call.failed` with the code `process-ended`, and a failed
  `tool` node. For an `unknown-outcome` call the node tells the model the effect may have
  happened, so the next turn can check before trying again.
- The step and the run fail with `process-ended`, or `request-abandoned` when a request was
  open.

Nothing runs again, because a host that just started often has nobody watching the turn.

### Carrying the run on

A host that passes `carryOn`, with the same settings a turn takes, gets the
conversation's active run carried on instead. That suits an agent that works with
nobody waiting on it.

- `re-execute` and `retry` calls run again, under the key they had before.
- Each `unknown-outcome` call goes to the host's `unknownOutcome` handler. It returns the
  call's result, asks for a retry, or fails the call. With no handler, the call fails.
- Calls the step asked for and never started run, and the loop goes on the way a resumed
  pause does.
- A step whose answer never reached the conversation fails, and a new step asks again.

Sub-runs and older runs are always ended. A run whose answer is already on the
conversation is ended too, because nothing is left to do.

### Who decides the process is gone

The host does, never a timeout. A host that has just started knows no turn of its own
is running. Recovery takes over each run's stream, so a process that was only stalled has
its next write rejected. A host that shares one conversation across processes must not
call `recoverRuns` while another process runs a turn there.
[Record 0066](./decisions/0066-a-host-recovers-every-run-a-crash-left-open.md) has the
reasoning.

## Races on the head

The [head](./glossary.md#head) is the message where the conversation's current branch ends. Two tabs, a person
taking over from the agent, or a resumed run can all try to move it at once.

Every command that moves the head or adds a message carries `expectedHeadNodeId`. The
conversation writer compares it with the real head. If they match, it applies the
command. If not, it rejects the command and returns the real head, and the client
refreshes. Whorl takes no locks, so a dead tab blocks nothing, and it merges nothing.
Each conversation has one writer, so the comparison is atomic for free.

The rejection is a return value, not an event. The HTTP host answers it with status 409
and the real head. When a run's own write is rejected, the run fails and the log records
`run.failed` with the code `stale-head`.
[Record 0028](./decisions/0028-commands-carry-the-expected-head.md) covers locks, merging
and an event for rejections.

Next on the reading path: [`seeing-what-happened.md`](./seeing-what-happened.md).
