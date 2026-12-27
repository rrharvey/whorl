# Diagnostics

<!-- covers: packages/whorl/src/diagnostics/** -->

Diagnostics tells you what went wrong, so you can debug it. The package,
`@rharvey/whorl/diagnostics`, sends records to a destination you choose, such as a [log](./glossary.md#log)
file or your tracing service. It reports three kinds of thing:

- **Traces of runs.** A [run](./glossary.md#run) is the work Whorl does to answer one user message. A [trace](./glossary.md#trace)
  shows which steps ran, which model and tool calls they made, how long each took, and
  how each ended. You read one trace end to end to see where a run went wrong.
- **Streamed text.** The small pieces of a reply that stream in as the model writes it.
  When a [stream](./glossary.md#stream) breaks, they are the only record of how far it got.
- **Faults.** Failures that are not facts about any conversation, so the log cannot hold
  them. A write rejected because a newer writer took over is one. A record nothing could
  decode is another.

Three rules keep diagnostics safe to turn on:

- **It never slows a run.** Sending a record returns nothing and is never waited on. A
  destination that throws has its error swallowed.
- **It keeps nothing.** It hands each record to your destination and forgets it. So it
  never holds up the deletion of a [conversation](./glossary.md#conversation).
- **It never sends content.** A piece of content reaches the destination as its type,
  size, hash and tags, never its bytes. The destination is often another company's
  service. An error's message can quote content, so only its code goes out unless you ask
  for more.

Whorl decides what is worth reporting. You decide where it goes. If that place is a
tracing service that accepts OpenTelemetry, [the OpenTelemetry reader](./opentelemetry.md)
sends it each run, model call and tool call, with nothing for you to translate.

## Setting it up

`createDiagnosticsReader` follows the log and turns [events](./glossary.md#event) into trace records. You pass
it the storage driver, the shared `StreamHub`, a sink and, optionally, a sampler. It
joins each conversation stream at its end, because past conversation history is not
what anyone is debugging. It reads each run stream from the start, so a trace is never
cut in half. `unfollowConversation` stops following one conversation.

To report streamed text, send the [writer](./glossary.md#writer)'s transient events through `deltaSink`. A run
writer has one `sink` option, so use `tee` to send transient events to both your client
and diagnostics.

`watchReaderLag` reports readers that fall behind the log. A reader that has died holds
every deletion behind it, so somebody needs to hear about it. `findStalledRuns` lists
runs whose last record leaves a model call open. It is a query you run, never a record
anyone keeps.

`measurementReporter` takes numbers a client measured, such as time to first token as
the user saw it. The destination labels them client-measured. They never become events,
because Whorl did not see them happen.

## Where records go

Whorl ships three sinks:

| Sink                   | What it does                                         |
| ---------------------- | ---------------------------------------------------- |
| `JsonlDiagnosticSink`  | Writes one record per line to a file, and rotates it |
| `callbackSink`         | Hands each record to a function, such as your logger |
| `MemoryDiagnosticSink` | Keeps records in memory, for tests                   |

`safeSink` wraps any sink so a throw is swallowed. `NO_DIAGNOSTICS` turns diagnostics
off.

Whorl writes to no logger of its own. If you want framework faults in the same file as
your application logs, pass a `callbackSink` that forwards to your logger.

## Sampling

A sampler keeps or drops whole traces, never single events. `sampleRate(rate)` hashes
each record's `traceId` and keeps the trace when the hash falls under the rate. Every
process reaches the same answer about the same trace, with nothing shared or recorded.

- **The default keeps everything.** A trace you dropped is gone at the moment you need
  it. A large bill is something you can see and fix.
- **Faults are always kept,** whatever the rate. A fault from a dropped trace arrives
  alone, with none of the [steps](./glossary.md#step) that led to it.
- **A trace from outside is honored.** The HTTP host reads the `traceparent` header, the standard
  way one service passes its trace id to the next, on the routes that write. Both systems then hash the same id and
  agree. A missing or malformed header gets a fresh id.

## What a record says about content

A [content part](./glossary.md#content-part) reaches the sink as its `mediaType`, `bytes`, `hash` and `tags`.
`contentShape` produces this. The bytes, a resolved reference and the `preview` never
leave. If you truly need content in your diagnostics, write a sink that reads the log
itself, where a security review can see it. Whorl offers no setting to send content.

## What a record says about a failure

A trace record for a `*.failed` event carries a `failure` with the error's `code`, and
`retriable` when the event says. The code is enough to count failures and alert on them.

The error's message stays behind, because it is free text that can quote content. When a
reply should be JSON and is not, the message quotes the start of the reply. A tool can put
anything in its own error. The full message is always in the log, where
[the dev tools](./devtools.md) show it.

Pass `revealErrorMessages: true` to `createDiagnosticsReader` to send the message too. Do
that when the destination is as trusted as your database, such as a file on the same
machine ([0076](./decisions/0076-diagnostics-keeps-back-error-messages.md)).

A fault can carry a message of its own, such as a database error. It describes Whorl or
your infrastructure, and it is always sent.

## Severity

`severityOf` works out a record's severity from its event type:

| Event type ends in | Severity |
| ------------------ | -------- |
| `.failed`          | `error`  |
| `.expired`         | `warn`   |
| `.retried`         | `warn`   |
| `.denied`          | `info`   |
| `.cancelled`       | `info`   |
| anything else      | `info`   |

Events carry no severity field. The mapping lives in the diagnostics package, where it
can change in a point release.

## Things to know

- **Never list diagnostics as a deletion reader.** The [host](./glossary.md#host) configures which readers a
  deletion waits for. Diagnostics keeps no saved place in the log, so a deletion would
  wait for it forever. Nothing can detect the mistake, and it freezes every deletion in
  the [tenant](./glossary.md#tenant).
- **Deleting a conversation cannot reach your destination.** Whorl cannot erase records
  from another company's tracing service. Sending no content and keeping records for a
  short time are what protect users there. Retention is your policy.
- **A restart leaves a gap.** A diagnostics reader that was down misses what happened
  meanwhile. That fits a best-effort view with short retention.
  [The OpenTelemetry reader](./opentelemetry.md) saves its place, so it sends what finished
  while it was down.

## Decisions behind this page

- [0018](./decisions/0018-diagnostics-keeps-nothing.md): diagnostics keeps nothing, and
  never holds up a deletion.
- [0019](./decisions/0019-sample-by-trace-and-keep-every-fault.md): sample by trace, and
  keep every fault.
- [0020](./decisions/0020-diagnostics-sends-shape-never-content.md): diagnostics sends
  the shape of content, never the content.
- [0076](./decisions/0076-diagnostics-keeps-back-error-messages.md): diagnostics keeps back
  an error's message unless the host asks for it.
