# Crash recovery in detail

<!-- covers: packages/whorl/src/run/resume.ts packages/whorl/src/run/resume-turn.ts packages/whorl/src/run/abandon.ts packages/whorl/src/run/recover.ts packages/whorl/src/run/expire.ts packages/whorl/src/log/writer.ts packages/whorl/src/conversation/writer.ts -->

A server can stop in the middle of an answer: a deploy, a crash, a machine that loses power. The
conversation is safe, because Whorl saves each part as it happens. What is left is one unfinished
turn, which still looks as if it were running. This page shows how your server closes it, or carries
it on.

You need this only on a server of your own. `whorl-dev` does it for you, as
[Stop your agent halfway](./surviving-a-crash.md) shows.

The one function to know is `recoverRuns`. Call it for a conversation when your server first opens
it, before a new turn starts there. By default it closes the unfinished turn, and leaves a note so
that the model knows what happened. You can also ask it to carry the turn on from where it stopped,
which suits an agent that works with nobody watching.

The hard case is a tool that was cut off while it was changing something, such as sending an email.
Nobody can tell from the log whether the email went out. Whorl never hides that. It tells the model
the result is unknown, and lets your code look it up when you carry the turn on.

The rest of the page explains the promises behind this: what is saved and when, how a paused turn
picks up again, and what happens when two people change a conversation at once.

## Recovering after a crash

<!-- docs-check setup
import type { ConversationWriter } from '@rharvey/whorl/conversation'
import type { PrincipalId, TraceId } from '@rharvey/whorl/events'
import type { StorageDriver } from '@rharvey/whorl/log'
declare const driver: StorageDriver
declare const conversation: ConversationWriter
declare const traceId: TraceId
declare const principal: PrincipalId
-->

```ts
import { recoverRuns } from '@rharvey/whorl/run'

// `conversation` is the writer this server has just opened.
const recovered = await recoverRuns({
  driver,
  conversation,
  context: { traceId, initiator: 'system', principal },
})
```

It finds every turn in the conversation that never ended and isn't waiting for a person. For each
one:

- An unanswered request to the model is marked `abandoned`, so its possible cost is counted.
- An unfinished tool call gets an error result. For a tool that changes something, it tells the
  model that the change may have happened, so the model can check before trying again.
- The turn ends with the error `process-ended`, or `request-abandoned` if it was waiting for the
  model.

**Only call it when you know the old process is gone.** Whorl can't tell a dead server from a slow
one. If the old one was only slow, recovery takes the conversation over and the old server's next
write fails. That is why it is your call and not a timer's.

### Carrying the turn on

Pass `carryOn`, with the same settings a turn takes, and the newest unfinished turn continues:

- A tool that changes nothing runs again. So does one that declares `honorsIdempotencyKey`, with the
  same key it had before, so the other service can ignore the repeat.
- Any other tool that was cut off is handed to your `unknownOutcome` function. Look up what
  happened, and return the result, ask for another try, or fail the call. With no function, the call
  fails.

## What is saved, and when

Whorl gathers events for a moment and saves them together, in order. The log on disk never has a
gap. It always saves and waits at these points:

- before it sends a request to the model, because you may be charged for it
- before it runs a tool marked `effectful`, so a change is never made without a record that it was
  tried
- after each finished answer from the model
- when a turn ends or pauses
- on every change a user makes, such as a message or a new branch

A crash can lose only what came after the last of these, and none of that changed anything outside
Whorl. Text that was still streaming is lost too.

## Only one server at a time

Two servers can't write to one conversation at once. When a second one opens it, the first one's
next write is refused. This holds even when the first server only froze for a minute and then woke
up.

That protects the log. It can't protect the outside world, because the frozen server may already
have started a tool. Give the outside service the call's `idempotencyKey`, which stays the same
however often the call runs, so it can drop the second one.

## When a turn waits for a person

A turn that needs an [approval](./approving-tool-calls.md) or an answer from
[a tool in the browser](./client-side-tools.md) saves everything and stops. No process has to stay
up. When the answer comes, any server can carry the turn on from the log.

- **A wait runs out after an hour** unless you change it, with `suspensionTimeoutMs` on the tool or
  `defaultSuspensionTimeoutMs` in the agent's `assembly`.
- **If the conversation has moved on** in the meantime, the answer is refused and the turn fails
  with `stale-head`.

## Races on the head

Two tabs, or two people, can change a conversation at the same moment. So every change says which
message it thinks is the newest one, called the [head](./glossary.md#head). If it isn't, Whorl
refuses the change. Nothing is locked and nothing is merged.

The server answers 409 with the real newest message. Show the user the new state and let them decide
whether to send again.

The reasons are in records [0002](./decisions/0002-one-writer-per-stream.md),
[0006](./decisions/0006-record-intent-before-an-effect.md),
[0028](./decisions/0028-commands-carry-the-expected-head.md) and
[0066](./decisions/0066-a-host-recovers-every-run-a-crash-left-open.md).
