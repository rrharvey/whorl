# 0082. Progress is a hint that nothing depends on

**Status:** accepted. Recorded on 2026-12-30, from
[#214](https://github.com/rrharvey/whorl/issues/214).

## Context

A turn can run a host's code for many seconds: a hook that loads notes, a tool that searches and
sums up, a reply check that calls a model. The user's page had nothing to show for it. The code knew
which part it was on and had no way to say so.
[Record 0003](./0003-streamed-text-stays-out-of-the-log.md) let an event skip the log only when a
later saved event repeats what it says. Nothing later repeats "reading note 3 of 8".

## Decision

Tools, hooks, reply checks and resolvers are each handed `progress(data)`. Clients on the
conversation get one kind of event for all of them, `run.progress`.

- **An event may skip the log for one of two reasons.** A later saved event repeats it, or it is a
  hint. Nothing may depend on a hint, so losing one costs nothing.
- **`data` goes out as the host wrote it,** up to 4,096 bytes of JSON. Whorl doesn't read it.
- **Only a tool's progress names a tool call.** The browser client keeps it on that call. It keeps
  the rest on the run, and drops it when the model's next message arrives or the run stops, because a
  page needs to know what is happening now.
- **Progress can make a call show as pending.** A read-only tool's own events are saved after it
  ends, so progress is the first the client hears of the call. Only saved events end it.
- **The browser client keeps its old connection open until the new one is ready.** It changes
  connections right after a send, which is when a hook speaks first, and nothing sends a lost hint
  again.

## Consequences

- The log, recordings and replays stay the same.
- A page that loads during a turn shows nothing until the code next speaks.
- The host's code decides what the user may see, because Whorl can't check `data`.
- Step settings and custom policies can't send progress. They return at once, so there is no wait to
  explain.

## Options rejected

- **Progress from tools only.** It left the waits before the first answer and before a checked reply
  with nothing to show, and hosts have their own code in both.
- **A `progress` function to import and call from anywhere.** It would find the run through a
  feature of Node, so Whorl's core would depend on Node, and a call made outside a turn would
  silently do nothing.
- **An event for each kind of code.** Every client would handle four events the same way.
- **Saving progress in the log.** Every conversation would keep text nobody needs after the turn,
  and every recording would change.
- **Saving a read-only call's start before it runs,** so the client always hears of the call first.
  Every such call would wait for a disk write, and progress could still arrive before the saved
  event.
- **The host publishing on its own `bus`.** That depends on a key format private to Whorl, and it
  skips the step that decides what a client may see.
