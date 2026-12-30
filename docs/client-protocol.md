# The client protocol

<!-- covers: packages/whorl/src/browser/** packages/whorl/src/client/** -->

This page is for writing a client in a language Whorl has no library for, such as Swift or Kotlin. A
whorl host talks to its clients over one [stream](./glossary.md#stream) per
[conversation](./glossary.md#conversation) and a handful of HTTP routes. The page says what goes
over the wire, how a client rebuilds the conversation from it, how it picks up after a dropped
connection, and what it may assume.

`@rharvey/whorl/browser` is the reference client, and the rules here are the ones it follows. JSON
Schemas describe every message, and eight recorded conversations let you prove that your client
behaves the same way.

## The rules in short

- Every request names protocol version 1 in a `Whorl-Protocol` header.
- The client builds its message tree from durable events alone.
- Token [deltas](./glossary.md#delta) show the answer early, may be dropped, and never replay. So a
  client throws away streamed text on each new connection.
- The client saves one position per stream, read from each event's own `seq`, and sends both when it
  reconnects. It drops a second copy of any event id.
- Every write names the [head](./glossary.md#head) the client believes is current, and a stale one
  gets a 409 with the real head.
- Unknown event types and unknown fields get ignored.

## Where the contract lives

| File                          | What it holds                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `client-protocol.schema.json` | Client events, SSE frames, stream parameters, HTTP request and response bodies |
| `fixture.schema.json`         | The shape of a fixture file                                                    |
| `fixtures/*.json`             | Nine recorded conversations with checkpoints                                   |

The schema uses JSON Schema draft 2020-12. Its root validates one client event. Every other shape
sits under `$defs` by name: `SseFrame`, `StreamQuery`, `StaleHead`, and so on. The schema describes
protocol version 1, and `ProtocolVersion` holds that number.

The published schema allows fields and event types it does not list, because a client ignores what
it does not recognize. The tests in `packages/whorl/src/browser` hold a strict copy of it against
every event type, every frame and HTTP answer from a real [host](./glossary.md#host), and the
fixtures, so a field the schema forgot fails the build. `WHORL_WRITE_FIXTURES=1` rewrites the
fixtures after a deliberate change.

## The protocol version

Every request and stream connection sends the header `Whorl-Protocol: 1`, as plain digits. A request
with no version, or one the host can't speak, gets
`406 {"error":"unsupported-protocol","supported":[1]}` before the host checks who is calling. No
other answer uses 406. Retrying can't fix it, so a client stops and tells the user. If every number
in `supported` is higher than the client's own, the user needs a newer app.

The number stays the same for a change every client already ignores: a new field, a new event type,
or a new value in a list that may grow. It goes up when a field is removed or renamed, or when an
event comes to mean something else.

## Connecting

A client opens `GET /conversations/{id}/stream`. The host answers with server-sent events (SSE), the
web's standard for a one-way stream of text messages over a plain HTTP response, with content type
`text/event-stream`.

A client sends whatever credential the host asks for on every request and reconnect. The host
answers 401 for no identity and 403 for no access, before the route runs. A 403 with
`{"error":"access-denied"}` is about this one conversation. A client stops reconnecting its stream,
because asking again gets the same answer. The host may also end an open stream when it takes a
user's access away, and the reconnect then gets that 403. The schema leaves identity out of every
request shape. The reference host's `identity` function is in [`hosting.md`](./hosting.md).

The protocol's own query parameters are three:

- `runId`: one [run](./glossary.md#run) to watch besides the conversation. A connection watches at
  most one.
- `sinceConversationSeq`: the highest `seq` seen on the conversation stream.
- `sinceRunSeq`: the highest `seq` seen on the watched run's stream.

A client leaves out a position it has never moved. The host replays everything after each position,
then stays open and sends new events as they land.

## Frames

Each frame is an `event:` line, an `id:` line on durable events, one `data:` line holding the event
as JSON, and a blank line. The `event:` line repeats the event's `type`, so a client may switch on
either.

```
event: message.appended
id: 3
data: {"id":"evt_14","type":"message.appended","durability":"durable",...}
```

The `id:` line carries the event's `seq`, and a client never resumes from it. The conversation and
every run number their events separately from 1, so two frames on one connection can carry the same
`id:`. For the same reason the protocol does not use the `Last-Event-ID` header.

One frame breaks the pattern. `caught-up`, with `data: {"protocol":1}`, arrives once per connection,
after the host has replayed everything since the client's positions. Its `protocol` is the version
the connection speaks. A client may show "live" from that point. Deltas can arrive before it,
because they flow from the moment the connection opens.

## The events

Every client event carries an envelope: `id`, `type`, `durability`, `ts`, `conversationId`, and
`payload`, plus `runId`, `stepId`, `toolCallId`, `seq`, and `causedBy` where they apply. `ts` is
wall-clock time for display only. `causedBy` may name an event the client never receives.

`durability` splits the events in two. A durable event has a `seq` and is a fact. A transient event
has no `seq` and may be dropped. A delta may also be merged, and repeats something a later durable
event says. `run.progress` repeats nothing and is only a hint, so a client never depends on it.
`runId` says which stream a durable event counts on. A durable event with a `runId` counts on that
run's stream, and one without counts on the conversation's.

<!-- generated: client-events. Run pnpm docs:generate to update it, never edit it by hand. -->

| Event                      | Stream                 | Payload fields                                                                                                                                    |
| -------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `message.appended`         | conversation           | `nodeId`, `role`, `parts`, and optional `parentNodeId`, `skill`, `interrupted`, `reasoning`, `toolCalls`, `toolCallId`, `isError`, `fromToolCall` |
| `branch.created`           | conversation           | `fromNodeId`, `reason`                                                                                                                            |
| `path.moved`               | conversation           | `toNodeId`, and optional `fromNodeId`                                                                                                             |
| `run.status.changed`       | conversation           | `runId`, `status`, and optional `toolCallId`, `waitingFor`                                                                                        |
| `tool.call.expired`        | conversation           | `name`, `runId`, `waitedMs`, `timeoutMs`                                                                                                          |
| `run.started`              | run                    | `runKind`                                                                                                                                         |
| `run.completed`            | run                    | `stepCount`, and optional `endedBy`                                                                                                               |
| `run.failed`               | run                    | `code`, `message`, and optional `retriable`                                                                                                       |
| `run.cancelled`            | run                    | `parts`, `deltaCount`, and optional `usage`, `firstTokenAt`, `lastTokenAt`                                                                        |
| `run.paused`               | run, in a step         | `stepIndex`, `head`, and optional `waitingFor`                                                                                                    |
| `run.progress`             | none, sent live only   | `index`, `data`                                                                                                                                   |
| `step.started`             | run, in a step         | `stepIndex`                                                                                                                                       |
| `step.completed`           | run, in a step         | `stepIndex`                                                                                                                                       |
| `step.failed`              | run                    | `code`, `message`, `stepIndex`, and optional `retriable`                                                                                          |
| `context.compacted`        | run                    | `substitutions`, `runId`                                                                                                                          |
| `model.response.completed` | run, in a step         | `stopReason`, `usage`, `deltaCount`, and optional `firstTokenAt`, `lastTokenAt`                                                                   |
| `model.response.failed`    | run, in a step         | `code`, `message`, `parts`, `deltaCount`, and optional `retriable`, `usage`, `firstTokenAt`, `lastTokenAt`                                        |
| `model.output.delta`       | none, sent live only   | `anchorId`, `deltaIndex`, `text`                                                                                                                  |
| `tool.call.requested`      | run, for one tool call | `name`, `arguments`, and optional `candidateIds`                                                                                                  |
| `tool.call.authorized`     | run, for one tool call | `decidedBy`                                                                                                                                       |
| `tool.call.denied`         | run, for one tool call | `code`, `message`, and optional `retriable`                                                                                                       |
| `tool.call.started`        | run, for one tool call | `name`                                                                                                                                            |
| `tool.call.completed`      | run, for one tool call | `name`, `result`, `isError`, `durationMs`, `fulfilledBy`, and optional `endTurn`                                                                  |
| `tool.call.failed`         | run, for one tool call | `code`, `message`, `name`, `durationMs`, and optional `retriable`, `fulfilledBy`                                                                  |

<!-- end generated -->

`tool.call.expired` names its call in `toolCallId`, so a client drops that pending call when the
event arrives. Events in older logs carry no `toolCallId`.

The host's [projection](./glossary.md#projection) drops everything else before it reaches the
stream. The prompt [recipe](./glossary.md#recipe) (`context.assembled`), the request record
(`model.request.started`), provider retries, [slot](./glossary.md#slot) writes, and the deletion
mark never go out. Neither do reasoning deltas or partial tool arguments. Most tools' arguments are
withheld, and a delta carries no tags to redact by, so `toClientEvent` keeps argument deltas off the
stream entirely.

`toClientEvent` builds each payload from a list of named fields, and drops any other field whatever
tags a host reveals.

The dropped events still took their numbers, so a run's `seq` jumps on the client side.
`step.started` at 2 and `model.response.completed` at 5 is normal. A client never treats a gap in
`seq` as loss.

Content rides events as a list of parts, and each part's `kind` says where its bytes are. An
`inline` part holds them in `data`, a `ref` part points at a stored [blob](./glossary.md#blob) by
`uri`, and a `redacted` part means the host withheld them. All three carry `mediaType`, `bytes`,
`hash`, and `tags`. By default a client sees the user's words and the model's output, and every tool
result arrives redacted. A call's arguments arrive `inline` when a person has to answer it, or when
its tool sets `showArguments`, and redacted otherwise. So does the `endTurn` text on
`tool.call.completed` while a guardrail checks endings, because it is tagged `internal` until the
check passes. The tags are `user-content`, `model-output`, `internal`, `tool-io` and `secret`, and a
client treats a part with no tags as private.

## Building the tree

A fold is a function that reads events in order and builds up a view, like `reduce` over an array.
The client folds the tree from three durable events and nothing else.

- `message.appended` adds the [node](./glossary.md#node) under `parentNodeId` and moves the head to
  it. A node already in the tree, or a parent the client has never seen, leaves the tree unchanged.
- `branch.created` records that the next message starts a [branch](./glossary.md#branch) at
  `fromNodeId`. It is descriptive, because the fork already shows as a node with two children. Its
  `reason` is `edit`, `regenerate`, `retry`, or `fork`, and the list may grow.
- `path.moved` moves the head to a node that already exists. It appends nothing.

The current path runs from a root down through parents to the head.

Nothing orders events across streams. The answer's `message.appended` travels on the conversation
stream and its `model.response.completed` on the run stream, and either can arrive first. When it
resends history, the reference host sends the conversation's events before the run's.

An assistant message with `fromToolCall` set has no model response at all. A tool's result wrote it,
so no deltas come before it and no `model.response.completed` follows. The client folds it like any
other message.

## Provisional state

Two things are in flight until a durable event settles them.

**Streamed text.** Each `model.output.delta` carries `anchorId`, `deltaIndex`, and `text`. The
client joins the text per `anchorId` in arrival order. `anchorId` names an event the client never
receives, so it is only a grouping key. A gap in `deltaIndex` means a delta was dropped or merged,
and both are legal. The streamed text for a [step](./glossary.md#step) clears when
`model.response.completed` or `model.response.failed` arrives with the same `runId` and `stepId`.

Those two events travel on the run stream, so a client watching only the conversation never sees
them. The reference client watches the run while it is active for that reason. Deltas reach every
connection to the conversation either way.

The answer's message often lands before the event that clears its deltas. The reference client shows
both for that moment, and a client may instead hide the streamed text once the message lands.

**Pending tool calls.** A call becomes pending at `tool.call.requested`, or at its first
`run.progress` if that comes sooner, and its status follows `started` and `completed`. It stays
pending until a tool-role message naming its `toolCallId` lands in the tree. The assistant message
that asked for the call does not settle it, because that is exactly when a client shows "waiting for
you" on a client-side tool, or asks a person to approve a call. `tool.call.authorized` moves a call
to `authorized`. `tool.call.denied` and `tool.call.failed` settle a call at once, because no result
message follows them.

**Progress.** The host's code may say what it is doing during a turn. Each `run.progress` carries
`index` and `data`. `data` is any JSON the code wrote, so the client and the host agree on its
shape. `index` counts across the run, so a jump in it means one was dropped. A run that resumes
after a pause counts from 0 again.

- **With a `toolCallId`,** a tool sent it. The client keeps the latest `data` beside the pending
  call, and drops it with the call.
- **With none,** a hook, a reply check or a [resolver](./glossary.md#resolver) sent it. The client
  keeps the latest `data` beside the run. It drops it when a delta or `run.paused`, `run.completed`,
  `run.failed` or `run.cancelled` arrives for that run, or when an assistant message lands.

A tool's progress often arrives before the call's own `tool.call.requested`, because the host writes
a read-only tool's events to the log in a batch, after the tool has finished. So progress for a call
the client does not hold makes that call pending, as `started`, unless its tool message is already
in the tree.

## Following a run

The 202 from `POST /conversations/{id}/messages` carries the new `runId`, and the client reconnects
watching it. It keeps reading the old connection until the new one sends `caught-up`, because the
run is already speaking and a transient event is never sent again. Some events then arrive on both,
and the client drops the second copy by `id`. A client that did not start the run, such as a
reloaded page, finds it through `run.status.changed` markers on the conversation stream. Each one
names a run and its status: `running`, `paused`, or `finished`. The reference client reads only the
last marker before `caught-up`, so a long history does not set off one reconnect per old run.

A run ends with `run.completed` or `run.failed`. A cancelled run ends with `run.failed` and code
`cancelled`, whether it was working or paused. Once the run ends, the client stops watching it.

A client-side tool pauses the run, and so does a call that needs a person's approval. `run.paused`
names the call, and a `paused` marker names it on the conversation stream. Both carry `waitingFor`,
which says what the run waits for:

- `result`: a client-side tool's answer. The client sends it with `POST /runs/{runId}/tool-result`.
- `approval`: a person's yes or no on a call that has not started. The client sends it with
  `POST /runs/{runId}/tool-decision`, as `decision` with `approved` and an optional `reason`. A yes
  runs the call on the host. A no writes `tool.call.denied` with code `declined`
  ([`approving-tool-calls.md`](./approving-tool-calls.md)).

Someone else may answer first, from another tab or device. The call's `tool.call.authorized`,
`denied`, `completed` or `failed` then arrives on the run stream after `run.paused`, and the run
waits for nothing.

A user may also stop the run in place of answering, with `POST /runs/{runId}/cancel`. The client
sends `conversationId`, because the host finds a paused run only through its conversation. The
waiting call gets a tool message with `isError`, and then `tool.call.denied` or `tool.call.failed`
with code `cancelled`.

A log written before approvals existed has no `waitingFor`, which means `result`. Either way the run
resumes on the same stream.

## Reconnecting

A dropped connection costs nothing durable. The client reconnects with its two positions, and the
host sends only what is newer. The rules:

- **One position per stream, from the event's `seq`.** A durable event with no `runId` moves the
  conversation position. One with the watched run's `runId` moves the run position. An event from
  any other run moves nothing.
- **A new run starts its position at zero.** Watching a different run, or none, resets the run
  position and keeps the conversation one.
- **Drop the second copy of an id.** Delivery is at-least-once, so a resend is legal. The positions
  already stop most replays, so the reference client remembers only the last 1,024 ids.
- **Throw away streamed text on every new connection, the first one included.** Deltas never replay.
  Text streamed before the drop may have missed pieces, and the pieces sent while the client was
  away are gone.
- **Keep the pending tool calls of the run you still watch.** They come from durable events, and the
  host sends nothing from before the run position again, so a call thrown away would never come
  back. Throw away the calls of a run you stop watching.
- **Keep the progress of the run you still watch.** Each one stands on its own, unlike a piece of
  text. The events that end it are durable, except for a delta, and the next delta ends it too.

After a reconnect, streamed text restarts at whatever delta arrives next, so a client may show only
the end of an answer until the message lands. A `deltaIndex` above 0 on the first delta for an
anchor tells the client it joined part way.

## Writing, and the head guard

<!-- generated: client-routes. Run pnpm docs:generate to update it, never edit it by hand. -->

| Route                                   | Request fields                                                                      | Success                                                                | Head guard |
| --------------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| `POST /conversations/{id}/messages`     | `text`, `expectedHeadNodeId`, and optional `agent`, `skill`, `files`                | 202 `runId`, `head`, `seq`                                             | yes        |
| `POST /conversations/{id}/branches`     | `text`, `expectedHeadNodeId`, `fromNodeId`, `reason`, and optional `skill`, `files` | 200 `head`, `seq`                                                      | yes        |
| `POST /conversations/{id}/path`         | `toNodeId`, `expectedHeadNodeId`                                                    | 200 `head`, `seq`                                                      | yes        |
| `POST /conversations/{id}/deletion`     | `reason`                                                                            | 200 `seq`                                                              | no         |
| `POST /runs/{runId}/tool-result`        | `conversationId`, `toolCallId`, `result`                                            | 202 `runId`                                                            | no         |
| `POST /runs/{runId}/tool-decision`      | `conversationId`, `toolCallId`, `decision`                                          | 202 `runId`                                                            | no         |
| `POST /runs/{runId}/cancel`             | optional `conversationId`                                                           | 202 `runId`                                                            | no         |
| `GET /conversations`                    | optional `agent`, `archived`, `limit`, `cursor`                                     | 200 `conversations`, and optional `nextCursor`                         | no         |
| `GET /runs/{runId}?conversationId={id}` | none                                                                                | 200 `runId`, `finished`, `pausedToolCallId`, and optional `waitingFor` | no         |
| `GET /conversations/{id}/skills`        | none                                                                                | 200 `skills`                                                           | no         |
| `POST /conversations/{id}/blobs`        | none                                                                                | 201 `uri`, `mediaType`, `bytes`, `hash`, and optional `name`           | no         |

<!-- end generated -->

Every route that moves the head takes `expectedHeadNodeId`: the head the client believes is current,
or `null` to claim the conversation is empty. The key is required either way. When another tab or
device moved the head first, the host refuses the write with
`409 {"error":"stale-head","actualHead":...}`. Nothing was written. The client adopts `actualHead`
and lets the user decide. It never resends the user's text by itself, because the user wrote it
against a conversation that has since changed.

The 202 from a send carries the new head, so a quick second write need not wait for the stream to
deliver it.

A send may carry `agent`, the agent the message is for, on a host that serves several. The first
message of a new conversation binds the conversation to that agent, and a send that leaves it out
gets the agent the host chooses for the caller. A send for a conversation of another agent gets
`409 {"error":"other-agent","agent":...}`, where `agent` names the conversation's agent, or `null`
for one with no binding. Nothing was written, and resending the same request cannot succeed. The
branch, path and tool-result routes give the same 409 for a conversation of an agent the host does
not serve ([`serving-several-agents.md`](./serving-several-agents.md)).

A write to a deleted conversation gets `410 {"error":"deleted"}`, and retrying cannot fix it. Other
refusals carry a short `error`: `not-running` from a cancel, `no-such-run` from `GET /runs/{runId}`,
and `already-running` from a tool result sent to a run that is still going.

## Listing conversations

`GET /conversations` answers with a page of the conversations the caller may read, most recently
active first, as `conversations` and an optional `nextCursor`. The client sends `nextCursor` back as
`cursor`, unchanged, until a page has none. A page may be short, or empty, and still have one,
because the host skips conversations the caller may not read. A conversation that takes a message
between two pages moves to the front. So a client asks again with no cursor to refresh, and drops a
row whose id it already shows. A host whose storage cannot page this way answers 501.

## Skills a person may call

`GET /conversations/{id}/skills` answers with `skills`: the `name`, `description` and optional
`argumentHint` of each [skill](./skills.md) a person may call here. It works before the first
message, when an optional `?agent=` names the agent the conversation will start with.

A send or a branch calls one by naming it in `skill`. Its `text` is then the skill's arguments, and
may be empty. The host never reads a call out of `text`, because it cannot tell a command from a
message that starts with a slash. A client that takes typed commands splits `/name arguments` itself.

Any name not in the list gets `400 {"error":"unknown-skill","skill":...}` and nothing is written.
The answer is the same for a skill only the model may load, so a client cannot learn that one
exists. The message on the stream carries `skill` with the name, and never the text the model reads
for it.

## Files

A message carries files in two steps, so the message itself stays small JSON. The client first sends
each file's raw bytes to `POST /conversations/{id}/blobs`, with the media type as its `Content-Type`
and an optional `?name=`. The host answers 201 with the stored file's `uri`, `mediaType`, `bytes`
and `hash`. The message then lists those files in `files`, each by `uri`, `mediaType` and `name`,
and its `text` may be empty. A type the host does not take gets `415 {"error":"unsupported-media"}`.
`GET /conversations/{id}/blobs?uri=` serves a file back to a caller who can see a message that names
it, and answers 404 to anyone else. [`images-and-files.md`](./images-and-files.md) says what the
model receives.

## Deletion

Nothing on the stream says a conversation was deleted. The stream stays open and silent, a run that
was going fails with code `conversation-deleted`, and the client learns of the deletion from the 410
its next write gets.

## What a client must and must not assume

A client must follow the rules above: send the version, ignore what it does not know, drop duplicate
ids, build the tree from durable events, reset streamed text on each connection, and handle 409
and 410. It treats `ref` content as something to fetch and `redacted` content as present but
withheld.

A client must not assume:

- That deltas arrive, arrive once, or arrive in a gapless run of `deltaIndex`.
- That progress arrives at all, or that a tool's arrives after the call's own events.
- Any order between the conversation stream and a run stream.
- That `seq` values are consecutive on its side.
- That `causedBy` names an event it will receive.
- That a run ends with `run.cancelled`, or that a stream announces a deletion.

## The fixtures

Each fixture is one conversation as a client sees it, as a list of connections. Each connection
holds the `request` the client must send, the `frames` in arrival order, and `checkpoints` with the
state expected after a given number of frames. A conforming client replays each connection with its
own parser and fold, and compares its state at every checkpoint. `protocol-fixtures.test.ts` does
this with `@rharvey/whorl/browser`'s own code.

| Fixture              | What it shows                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `simple-turn`        | An empty conversation, a send, the switch to watching the run, the answer                   |
| `tool-call`          | A host-side tool, then a client-side tool that pauses the run until answered                |
| `progress`           | A hook, a tool and a reply check that say what they are doing, with some of it lost or late |
| `tool-ends-turn`     | A tool result that ends the run with the host's text, after one model call                  |
| `branch-and-switch`  | An edit that forks the tree, then a switch back, all from a replay                          |
| `reconnect-mid-run`  | Two drops while streaming, lost and dropped deltas, and a duplicate frame                   |
| `drop-while-paused`  | A drop while a call waits for approval, then a stop in place of an answer                   |
| `interrupted-stream` | A cancel mid-answer, leaving an assistant message marked `interrupted`                      |
| `deletion`           | A deletion mid-run, with a silent stream and a run failed for that reason                   |

## Open issues

- Deletion signal on the stream ([#11](https://github.com/rrharvey/whorl/issues/11))
