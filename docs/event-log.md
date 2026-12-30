# The event log

<!-- covers: packages/whorl/src/log/** packages/whorl/src/client/** packages/whorl/src/audit/** packages/whorl/src/http/projections.ts -->

Everything your agent does is written down once, in order, in a list called the event log. Each
entry, an [event](./glossary.md#event), says one thing that happened: a user sent a message, a tool
started, the model answered. Entries are never edited.

You don't need this page to build an agent. Read it if you want to know how Whorl works inside, or
if you plan to write code that reads the log yourself. [Event types](./event-types.md) lists every
kind of entry, and [The conversation](./conversation.md) explains how messages and branches are
built from them.

## Why Whorl keeps a log

Everything else Whorl shows you is worked out by reading that list. The chat history is one reading
of it. So are the cost figures, the audit trail, and the screens in the dev tools. Git works the
same way: the commits are the record, and the files you see are worked out from them.

This design is the reason for most of what Whorl can do. A conversation survives a crash because it
is already on the disk. The dev tools can rebuild a request from last month because what went into
it was written down. And a cost figure that was wrong can be worked out again.

## How the log is laid out

The log is split into streams. Each conversation has one stream for its messages and branches. Each
[run](./glossary.md#run), the work of answering one message, has a stream of its own. Within a
stream, events are numbered 1, 2, 3 with no gaps. The number is called `seq`. A reader remembers the
last one it handled and asks for what comes after.

Only one writer may add to a stream at a time. If a second process opens the stream, it takes over,
and the database refuses anything more from the first one. This is what keeps two servers from
mixing up one conversation.

Whorl keeps events in memory for a moment and saves them in groups. It always saves before it does
something that can't be undone: before it calls the model, and before it runs a tool that changes
something outside Whorl. [Crash recovery](./crash-recovery.md) has the details.

The small pieces of an answer that stream in as the model writes never go in the log. They go
straight to the browser, and the finished answer is saved.

## Who reads it

```mermaid
flowchart TD
    run[A run] -->|events| log[(The event log)]
    run -->|streamed text| client[Browser]
    log --> conv[Conversation]
    log --> audit[Audit trail]
    log --> metrics[Metrics]
    log --> other[Diagnostics and OpenTelemetry]
    log --> client
```

| Reader                              | What it keeps                                          |
| ----------------------------------- | ------------------------------------------------------ |
| [Conversation](./conversation.md)   | Messages, branches and slots                           |
| Audit trail                         | Tool calls, decisions and deletions, and who made them |
| [Metrics](./metrics.md)             | Token counts, timings and costs                        |
| [Diagnostics](./diagnostics.md)     | A sample of traces, with no content                    |
| [OpenTelemetry](./opentelemetry.md) | Nothing. It sends what it reads to your tracing tool   |
| [The client](./client-protocol.md)  | What a user may see                                    |

Each reader goes at its own pace and saves its place. One that is slow, or down, never stops an
agent. It catches up later. Whorl may show a reader the same event twice after a crash, and never
skips one.

## What a browser sees

The log holds everything, including system prompts, tool results and the model's reasoning. Before
an event goes to a browser, Whorl removes what the user may not see. By default that leaves the
user's own words and the model's answers. A tool's arguments go out only when a person has to answer
the call, or when the tool sets `showArguments`. What your code sends with
[`progress`](./react.md#show-what-your-agent-is-doing) is not in the log, and goes out as written.

A browser that loses its connection sends the last number it saw, and gets everything after it.
Streamed text is not sent again, and the finished answer takes its place.

## The audit trail

The audit trail answers one question: what did the system do, and for whom? It keeps every tool
call, every decision to allow or refuse one, and every request to delete a conversation. Turn it on
by adding it to your server's `projections` ([Hosting](./hosting.md#metrics-audit-and-tracing)).

- **Who acted.** Each record says whether the model, a user or the system started it, and names the
  person by the id you gave Whorl. It never holds a name or an email.
- **What it holds of the content.** A size and a hash for each tool call's arguments and result,
  never the text. A short value could be guessed from its hash.
- **It outlives the conversation.** The records stay when a conversation is
  [deleted](./deleting-a-conversation.md).

Because a tool that changes something is logged before it runs, the trail can always say whether it
was tried, even when the server died in the middle.

## Reading the log yourself

`createProjection` in `@rharvey/whorl/log/advanced` builds a reader of your own. You give it a
function that handles events and a place to keep the results. Whorl follows the streams and saves
your place.

- **Expect the same event twice.** Save rows under the event's id, and don't add to a running total.
- **Save your results first, then your place.** Whorl's readers for SQLite and Postgres save both at
  once.
- **Name it in `register`** when you
  [erase conversations](./deleting-a-conversation.md#the-readers-to-wait-for), so nothing is erased
  before your reader has seen it.
- **To rebuild it, start a second one under a new name.** Switch over once it has caught up. Going
  back to the start under the old name would show users less and less while it worked.
- **Take care with what you copy.** The raw log holds every tenant's text with nothing removed.
  Check which fields you read, and never copy a whole event into a table that more people can see.

The reasons behind this design are in [the decision records](./decisions/README.md), starting with
[one log, and every other record is a view of it](./decisions/0001-one-log-every-record-is-a-view.md).
