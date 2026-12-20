# 0005. Audit scope is a filter over the log

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md` and `packages/whorl/src/audit/filter.ts`.

## Context

Audit answers one question: what did the system do, and on whose behalf? Which events
belong in audit changes over time. A security review may ask next quarter for events
nobody thought to keep today. If audit scope decided what gets written, an event left out
today would be gone for good.

## Decision

Whorl writes every event to the log whatever audit wants. The audit reader in
`packages/audit` applies a versioned filter as it reads. Each audit record carries
`auditFilterVersion`, the version of the filter that let it in.

The default filter keeps every tool call, decisions to allow or deny a tool call, human
approvals, configuration changes, and the mark that starts a deletion. It keeps every tool
call, including read-only ones. Whether a call has outside effects is recorded only on
`tool.call.started`, so keeping only effectful calls would mean remembering, per call,
what its start event said. That memory would have to survive a restart, and a restart
that lost it would leave a hole in the trail.

Each record also carries the actor chain from the event: `initiator`, `principal` and
`parentRunId`. A principal is a stand-in ID the host issues. Audit never stores a name
or an email.

## Consequences

- Widening the filter is retroactive. Rebuild the audit store, and it picks up past
  events that are still in the log.
- "Why is this missing from audit?" always has an answer: the filter version on nearby
  records.
- Audit stores some rows about read-only tool calls.
- Approval and configuration events are in the default scope though nothing writes them
  yet. Audit keeps them from the first day something does.

## Options rejected

- **Deciding audit scope at write time.** An event that was never written cannot be
  recovered.
- **Keeping only tool calls with outside effects.** It needs state that must survive a
  restart, and losing that state would silently drop the record of a real effect.
