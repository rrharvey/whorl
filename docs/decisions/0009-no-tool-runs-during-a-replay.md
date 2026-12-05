# 0009. No tool runs during a replay

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-replay.md`.

## Context

A replay runs a recorded turn again under a new configuration. It is meant to be safe to
point at production traffic. A replay that sent an email or charged a card again would
make that impossible.

## Decision

Every tool call in a replay goes to a fulfiller, a stand-in the run loop consults before
it would call a tool handler. The fulfiller always answers, with a recorded result, a
stub, or a failure. It has no way to say "I have nothing, run the real tool". The line
that calls a real handler sits in a branch the fulfiller path returns before, so no tool
can run under a replay. No flag or experiment setting turns this off.

The loop still makes two decisions itself before the fulfiller: it denies a call to a
tool the run never declared, and it denies arguments that are not valid JSON. Both are
pure functions, so a replay makes the same denial a live run would.

## Consequences

- An effectful tool cannot run during a replay, as a matter of control flow.
- Taking a tool away and replaying works, because the denial is made again.
- A miss fails the call the way a live failure would, and the model can recover.
- A shim-answered call is written with `fulfilledBy` kind `system` and a `fixture` block
  naming the recording, so the log never claims a tool ran.

## Options rejected

- **Wrapping the tool registry.** The loop would write `fulfilledBy: {kind: 'tool'}` for
  a call no tool ran, a false statement in a permanent event. It also could not answer a
  client-side tool, which has no handler to wrap.
- **A fulfiller that can hand the call back.** The hand-back lands on the line that runs
  the real tool, at exactly the moment its recording is missing.
