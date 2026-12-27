# The event log

<!-- covers: packages/whorl/src/log/** packages/whorl/src/client/** packages/whorl/src/audit/** -->

Whorl keeps one record of everything that happens: the [event](./glossary.md#event) log.
The [log](./glossary.md#log) is the ordered list of events, each a short record of one
fact, kept on disk. Every other record Whorl keeps is
built by reading the log. The [conversation](./glossary.md#conversation) history, the audit trail, metrics,
diagnostics and what a connected client sees are all built this way.

Whorl calls each of those records a [projection](./glossary.md#projection). A projection works like a checked-out
working tree in git. It is a convenient copy you can delete and rebuild from the commit
history. If a projection and the log ever disagree, the log is right and the projection
gets rebuilt.

Read this page to learn who writes the log, who reads it, and what each reader keeps.
Four facts carry most of it:

- **One [writer](./glossary.md#writer) per [stream](./glossary.md#stream), many readers.** A writer adds events to the log. Readers
  follow the log at their own pace. A reader that is down or behind never stops a [run](./glossary.md#run).
  A failed write to the log does.
- **Streamed text stays out of the log.** The small pieces of a reply that stream in as
  the model writes go to connected clients only. The finished reply is logged.
- **The log keeps everything, and readers strip what they must not pass on.** The
  client reader hides system prompts and tool results. So code that reads the raw log
  directly needs a security review.
- **Audit is a filter over the log.** Widen the filter and rebuild, and audit picks up
  past events the old filter skipped.

## Streams, `seq` and epochs

The log is split into streams. Each conversation has one stream for its messages and
branches. Each run gets a stream of its own. A run is the work Whorl does to answer one
user message: the model calls, the tool calls, and the final reply.

The `LogWriter` in `@rharvey/whorl/log` adds events to a stream. It gives each event a `seq`,
a number that counts up from 1 within that stream with no gaps. A reader remembers the
last `seq` it handled, and asks for everything after it.

Only one writer may add to a stream at a time. When a writer opens a stream, the storage
driver gives it a new [epoch](./glossary.md#epoch) number. The driver rejects any write made under an older
epoch. If two processes both try to write one stream, the newer one takes over and the
older one's next write is rejected. [`surviving-a-crash.md`](./surviving-a-crash.md)
covers what happens to a run when that occurs.

## Who reads the log

```mermaid
flowchart TD
    run[A run] -->|durable events| log[(The event log)]
    run -->|streamed text| live[Live channel]
    log --> conv[Conversation]
    log --> audit[Audit trail]
    log --> metrics[Metrics]
    log --> diag[Diagnostics]
    log --> otel[OpenTelemetry]
    log --> client[Client stream]
    live --> client
    live -.->|optional| diag
```

Six readers can follow the log. Each keeps what its own job needs.

| Reader        | Package                                        | What it keeps                                    | Can it lose events? |
| ------------- | ---------------------------------------------- | ------------------------------------------------ | ------------------- |
| Conversation  | `@rharvey/whorl/conversation`                  | The message tree, rebuilt by reading the stream  | No                  |
| Audit trail   | `@rharvey/whorl/audit`                         | Tool calls, decisions and deletions, with actors | No                  |
| Metrics       | `@rharvey/whorl/metrics`                       | Token counts, timings and costs, never content   | No                  |
| Diagnostics   | `@rharvey/whorl/diagnostics`                   | Sampled traces, shape only, never content        | Yes, by sampling    |
| OpenTelemetry | `@rharvey/whorl-opentelemetry`                 | Nothing. It sends a span per run and call        | Yes, in a crash     |
| Client stream | `@rharvey/whorl/client`, `@rharvey/whorl/http` | What a user may see, live                        | Streamed text, yes  |

Nothing sits between the writer and the readers. Whorl has no message bus. The readers
each read the same log, and the `StreamHub` in `@rharvey/whorl/log` keeps that cheap. It runs
one shared loop per stream however many readers watch it. A writer in the same process
wakes the loop when it adds events, and a slow poll catches anything the wake missed.

A reader that stores records, such as audit or metrics, saves its place in the log as a
[checkpoint](./glossary.md#checkpoint). Deleting a conversation waits until every such reader has read past the
deleted events. [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md) explains
checkpoints, and [`deleting-a-conversation.md`](./deleting-a-conversation.md) explains
deletion.

## What a client sees

A client is a browser or app that shows the conversation to a user. The HTTP host,
`createHttpHost` in `@rharvey/whorl/http`, gives each conversation one stream of server-sent events. That stream
merges two sources:

- **Durable events**, read from the log. These are the milestones: a message was added,
  a [step](./glossary.md#step) started, a tool ran, the run finished.
- **Transient events**, from the live channel. These are the pieces of a reply as the
  model writes it. Each one carries
  `durability: 'transient'`, so a client can tell them apart.

A transient event may be dropped or merged with the next one, because the finished reply
reaches the log as a durable event. [`streaming-and-interruption.md`](./streaming-and-interruption.md)
explains how a client orders them.

The client is the least trusted reader, so `toClientEvent` in `@rharvey/whorl/client`
strips each event before it goes out. By default a client sees only the user's own words and the model's reply.
System prompts, tool results and the model's reasoning are hidden. So are a call's
arguments, unless a person has to answer that call
([0075](./decisions/0075-people-see-the-arguments-they-answer-for.md)). The
log itself keeps all of it, because audit and the dev tools need it.

## Reconnecting after a dropped connection

A client that loses its connection reconnects and catches up. It sends the last `seq`
it saw on the conversation stream as `sinceConversationSeq`, and on the run stream as
`sinceRunSeq`. The [host](./glossary.md#host) sends every durable event after those positions, then joins the
client to the live stream.

- **Streamed text is not replayed.** A transient event has no `seq`, so there is no
  position to resume from. The client gets the finished reply when it is logged.
- **The client skips events it already has.** The browser client in
  `@rharvey/whorl/browser` remembers event `id`s
  around the reconnect and drops repeats.
- **Only deletion shortens what a client can catch up on.** A client that comes back
  after its conversation was deleted finds it gone.

## The audit trail

Audit answers one question: what did the system do, and on whose behalf? It is a reader
like the others, so an audit store that is down never stops a run. It catches up later.

- **What it keeps.** Every tool call, each decision to allow or deny one, and the mark that starts
  a deletion. A person's approval of a tool call is a `tool.call.authorized` with
  `decidedBy: "human"` ([`approving-tool-calls.md`](./approving-tool-calls.md)). The filter
  also lets in `approval.*` and `config.changed` events, which nothing writes today.
- **Who acted.** Each record carries `initiator`, `principal` and `parentRunId` from the
  event. A [principal](./glossary.md#principal) is a stand-in ID the host issues for a person. The record never
  holds a name or an email, and only the host can map the ID back to a person.
- **Why a record is missing.** Each record carries `auditFilterVersion`, the version of
  the filter that let it in. Widen the filter and rebuild the audit store, and it picks
  up past events from the log.

The run also writes a record before any tool with outside effects runs. A tool declares
itself `effectful` when it changes something outside Whorl, such as sending an email.
Whorl writes its `tool.call.started` event to disk before the tool runs. After a crash,
the log can always say whether the tool was attempted.

## Commands that change a conversation

Six commands change a conversation: append a message, create a [branch](./glossary.md#branch), move the
[path](./glossary.md#path), archive it, unarchive it, and mark it deleted. Each one that moves the [head](./glossary.md#head) carries
`expectedHeadNodeId`. The head is the message the conversation currently ends on. If the
head has moved since the client last looked, the command is rejected and the client
retries with the new head.

The HTTP host gives each command a route except archive and unarchive, which a host's own
code calls on the `ConversationWriter`. Cancelling a run, sending a client-side tool's
result and answering an approval have routes of their own. Every route takes the [tenant](./glossary.md#tenant) and principal from
the host's identity [resolver](./glossary.md#resolver), never from the request body.
[`hosting.md`](./hosting.md#who-is-calling) explains the resolver.

## Reading the raw log directly

The log holds everything the readers strip out: system prompts, tool arguments, message
text, and every tenant's data side by side. Code that reads the storage driver directly
gets none of the stripping. So a new reader either goes through an existing projection
or gets a security review before it ships. The review asks three questions:

1. Which payload fields does it read, by name?
2. Does it ever copy a whole payload into a record it stores?
3. Does the place it writes to strip content to the same standard as the projection?

A host that needs a view Whorl does not ship can build its own projection with
`createProjection` from `@rharvey/whorl/log/advanced`. The host supplies a fold and a
store. Whorl follows each stream, saves the reader's position, and holds a conversation's
deletion until the reader has caught up. Pass `endsRun` as `endsStream`, so the projection
lets go of a run's stream once the run has ended.

## Where next

- [`events-reference.md`](./events-reference.md): the fields every event carries.
- [`storage.md`](./storage.md): the storage driver a host implements.
- [`surviving-a-crash.md`](./surviving-a-crash.md): what reaches disk, and when.
- [`how-a-turn-runs.md`](./how-a-turn-runs.md): every event one [turn](./glossary.md#turn) writes, in order.

## Decisions behind this page

- [0001](./decisions/0001-one-log-every-record-is-a-view.md): one log, and every other
  record is a view built from it.
- [0002](./decisions/0002-one-writer-per-stream.md): one writer per stream, enforced by
  the storage driver.
- [0003](./decisions/0003-streamed-text-stays-out-of-the-log.md): streamed text goes to
  clients only.
- [0004](./decisions/0004-redact-on-the-way-out.md): the log keeps everything, and
  readers strip what they pass on.
- [0005](./decisions/0005-audit-scope-is-a-filter.md): audit scope is a versioned
  filter.
- [0006](./decisions/0006-record-intent-before-an-effect.md): the intent reaches disk
  before a tool's outside effect.
- [0007](./decisions/0007-blobs-live-and-die-with-their-conversation.md): [blobs](./glossary.md#blob) are
  removed only with their conversation.
- [0008](./decisions/0008-resume-from-a-position-per-stream.md): a client resumes from
  one position per stream.
