# 0017. The dev tools server is an ordinary host

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`devtools.md` and `devtools-web-ui.md`.

## Context

While a developer builds an agent, they need to talk to it. A separate chat program would
duplicate what a host already does, and lag behind every feature Whorl adds.

## Decision

The dev tools server is an ordinary Whorl host. It opens conversations with its own
writer, registers the agent's tools, runs turns and resumes waiting runs. The web UI is
the development client. A message typed there is an ordinary message, and the UI learns
about its own writes by reading the log.

One rule limits it. The dev tools never open a writer on a conversation another host
owns, because the new writer would take over and the application's next write would
fail. Trying a change against someone else's run goes through capture and replay, into
new conversations.

## Consequences

- Every feature Whorl gains, such as suspension or compaction, works in the dev tools on
  the day it exists.
- What a developer watches while chatting is the record itself.
- The send route cannot enforce the rule, because a writer in another process leaves no
  mark to check. It is meant for local development, where `whorl-dev` is the only writer.

## Options rejected

- **A dedicated chat loop in the dev tools.** It would need its own path for every
  feature and could drift from how a real host behaves.
