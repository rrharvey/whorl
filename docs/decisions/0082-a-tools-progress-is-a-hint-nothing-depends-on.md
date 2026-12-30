# 0082. A tool's progress is a hint that nothing depends on

**Status:** accepted. Recorded on 2026-12-30, from
[#214](https://github.com/rrharvey/whorl/issues/214).

## Context

A tool that searches, reads and sums up can run for many seconds, and the user's page had nothing
to show for it. The tool knew which part it was on and had no way to say so.
[Record 0003](./0003-streamed-text-stays-out-of-the-log.md) let an event skip the log only when a
later saved event repeats what it says. Nothing later repeats "reading note 3 of 8".

## Decision

A tool calls `progress(data)`, and clients on the conversation get a `tool.progress` event.

- **An event may skip the log for one of two reasons.** A later saved event repeats it, or it is a
  hint. Nothing may depend on a hint, so losing one costs nothing.
- **`data` goes out as the tool wrote it,** up to 4,096 bytes of JSON. Whorl doesn't read it.
- **Progress can make a call show as pending.** A read-only tool's own events are saved after it
  ends, so progress is the first the client hears of the call. Only saved events end it.

## Consequences

- The log, recordings and replays stay the same.
- A page that connects during a call shows nothing until the tool next speaks.
- The tool's author decides what the user may see, because Whorl can't check `data`.
- Hooks, reply checks and slot resolvers can't send progress.

## Options rejected

- **Saving progress in the log.** Every conversation would keep text nobody needs after the turn,
  and every recording would change.
- **Saving a read-only call's start before it runs,** so the client always hears of the call first.
  Every such call would wait for a disk write, and progress could still arrive before the saved
  event.
- **The host publishing on its own `bus`.** That depends on a key format private to Whorl, and it
  skips the step that decides what a client may see.
