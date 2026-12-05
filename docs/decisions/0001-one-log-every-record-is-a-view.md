# 0001. One log, and every other record is a view

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`event-log.md`.

## Context

An agent framework keeps several records of the same events. It keeps the conversation
history, an audit trail, metrics, diagnostics and a live feed to the client. When each
of those keeps its own record, they drift apart. A developer then has to debug why the
trace says one thing and the UI says another.

## Decision

Whorl writes every fact once, to one ordered, durable event log. The conversation,
audit, metrics, diagnostics and the client stream are readers that build their records
from the log. Whorl calls those records projections. When a projection and the log
disagree, Whorl trusts the log and rebuilds the projection.

Readers follow the log directly. Whorl has no message bus between the writer and the
readers. Getting one event to five readers means five readers read the same log.

## Consequences

- Five records cannot disagree about what happened, because they all come from one
  source.
- A reader that is down or slow never stops a run. It catches up later. Only a failed
  write to the log can stop a run.
- Each reader can choose the guarantee it needs. Audit keeps every record it admits.
  Diagnostics samples. The client stream may drop streamed text.
- A durable event reaches the client only after its write to the log completes. That
  adds one step of delay.
- The log holds everything, including content that some readers must not pass on. See
  [0004](./0004-redact-on-the-way-out.md).

## Options rejected

- **A recorder per concern.** Each record would be simple on its own, but the records
  would drift apart. This is the problem the decision exists to solve.
- **A message bus that fans events out to subscribers.** A broker such as Kafka adds a
  service to run and a second place where ordering and durability must hold. The log
  already provides both.
