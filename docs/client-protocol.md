# The client protocol

A whorl host talks to its clients over one [stream](./glossary.md#stream) per [conversation](./glossary.md#conversation) and a handful of
HTTP routes. This page is the contract for a client written in any language. It says
what goes over the wire, how a client rebuilds the conversation from it, how it resumes
after a dropped connection, and what it may and may not assume. `whorl-browser` is the
reference client, and the rules here are the ones it follows.

The contract has three parts, all in
[`packages/browser/protocol/`](../packages/browser/protocol). A JSON Schema describes
every [event](./glossary.md#event), frame, and HTTP body. Seven fixtures record whole conversations as a client
sees them, with the state the reference client is in at chosen points. A fixture schema
describes the fixture files. A Swift or Kotlin client proves it conforms by replaying
the fixtures and matching every [checkpoint](./glossary.md#checkpoint).

The core rules, up front. Every request names protocol version 1 in a `Whorl-Protocol`
header. The client builds its message tree from durable events alone.
Token [deltas](./glossary.md#delta) show the answer early, may be dropped, and never replay, so a client throws
away everything provisional on each new connection. The client saves one position per
stream, read from each event's own `seq`, and sends both when it reconnects. It drops a
second copy of any event id. Every write names the [head](./glossary.md#head) the client believes is current,
and a stale one gets a 409 with the real head. Unknown event types and unknown fields
get ignored.

## Where the contract lives

| File                          | What it holds                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------ |
| `client-protocol.schema.json` | Client events, SSE frames, stream parameters, HTTP request and response bodies |
| `fixture.schema.json`         | The shape of a fixture file                                                    |
| `fixtures/*.json`             | Seven recorded conversations with checkpoints                                  |

The schema uses JSON Schema draft 2020-12. Its root validates one client event. Every
other shape sits under `$defs` by name: `SseFrame`, `StreamQuery`, `StaleHead`, and so on.
The schema describes protocol version 1, and `ProtocolVersion` holds that number.

The published schema allows fields and event types it does not list, because a client
ignores what it does not recognize. The tests in `packages/browser` load a strict copy
that refuses both, so a field the [host](./glossary.md#host) sends and the schema forgot fails the build. They
hold three sources to it. The first is one raw event of every forwarded type, typed
against the TypeScript event types and run through the real [projection](./glossary.md#projection). The second is
every frame and HTTP answer from a real host running real turns. The third is the
fixtures. A last check pins the type list. Every type the framework writes is either
listed or comes out of the projection dropped.

`protocol-fixtures.test-support.ts` builds the fixtures from raw events through the same
projection, and a test fails when the files fall behind it. `WHORL_WRITE_FIXTURES=1`
rewrites them after a deliberate change.

## The protocol version

Every request and every stream connection names the protocol version in one header,
`Whorl-Protocol: 1`. The host refuses a request with no version, or one it cannot speak,
with `406 {"error":"unsupported-protocol","supported":[1]}`, before identity and before
the route. It answers every request with the same header, and the `caught-up` frame
repeats the version. [`protocol-version.md`](./protocol-version.md) has the rule for when
the number goes up and what an old app does with the refusal.

## Connecting

A client opens `GET /conversations/{id}/stream`. The host answers with server-sent events
(SSE), the web's standard for a one-way stream of text messages over a plain HTTP
response, with content type `text/event-stream`.

Identity belongs to the host. A client sends whatever credential the host asks for,
usually headers the host defines, on every request and every reconnect. The host refuses
a request that proves no identity with 401, and one that may not use the route with 403,
before the route runs. A refused stream answers with a JSON body and no events.
whorl-browser reports it and retries like a dropped connection, so a header function
that refreshes a token gets another chance. The schema leaves identity out of every
request shape. The reference host's `identity` [resolver](./glossary.md#resolver) is in [`hosting.md`](./hosting.md).

The protocol's own query parameters are three:

- `runId`: one [run](./glossary.md#run) to watch besides the conversation. A connection watches at most one.
- `sinceConversationSeq`: the highest `seq` seen on the conversation stream.
- `sinceRunSeq`: the highest `seq` seen on the watched run's stream.

A client leaves out a position it has never moved. The host replays everything after each
position, then stays open and sends new events as they land.

## Frames

Each frame is an `event:` line, an `id:` line on durable events, one `data:` line holding
the event as JSON, and a blank line. The `event:` line repeats the event's `type`, so a
client may switch on either.

```
event: message.appended
id: 3
data: {"id":"evt_14","type":"message.appended","durability":"durable",...}
```

The `id:` line carries the event's `seq`, and a client never resumes from it. The
conversation and every run number their events separately from 1, so two frames on one
connection can carry the same `id:`. Whorl does not use the SSE standard's `Last-Event-ID`
resume header, for the same reason. It cannot say which stream it means.

One frame breaks the pattern. `caught-up`, with `data: {"protocol":1}`, arrives once per
connection, after the host has replayed everything since the client's positions. Its
`protocol` is the version the connection speaks. A client may show "live" from that point. Deltas can arrive before it, because they flow from the moment the
connection opens.

## The events

Every client event carries an envelope: `id`, `type`, `durability`, `ts`,
`conversationId`, and `payload`, plus `runId`, `stepId`, `toolCallId`, `seq`, and
`causedBy` where they apply. `ts` is wall-clock time for display only. `causedBy` may name
an event the client never receives.

`durability` splits the events in two. A durable event has a `seq` and is a fact. A
transient event has no `seq`, may be dropped or merged, and repeats something a later
durable event says. `runId` says which stream a durable event counts on. A durable event
with a `runId` counts on that run's stream, and one without counts on the conversation's.

<!-- generated: client-events. Run pnpm docs:generate to update it, never edit it by hand. -->

| Event                      | Stream                 | Payload fields                                                                                                                           |
| -------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `message.appended`         | conversation           | `nodeId`, `role`, `parts`, and optional `parentNodeId`, `interrupted`, `reasoning`, `toolCalls`, `toolCallId`, `isError`, `fromToolCall` |
| `branch.created`           | conversation           | `fromNodeId`, `reason`                                                                                                                   |
| `path.moved`               | conversation           | `toNodeId`, and optional `fromNodeId`                                                                                                    |
| `run.status.changed`       | conversation           | `runId`, `status`, and optional `toolCallId`                                                                                             |
| `tool.call.expired`        | conversation           | `name`, `runId`, `waitedMs`, `timeoutMs`                                                                                                 |
| `run.started`              | run                    | `runKind`                                                                                                                                |
| `run.completed`            | run                    | `stepCount`, and optional `endedBy`                                                                                                      |
| `run.failed`               | run                    | `code`, `message`, and optional `retriable`                                                                                              |
| `run.cancelled`            | run                    | `parts`, `deltaCount`, and optional `usage`, `firstTokenAt`, `lastTokenAt`                                                               |
| `run.paused`               | run, in a step         | `stepIndex`, `head`                                                                                                                      |
| `step.started`             | run, in a step         | `stepIndex`                                                                                                                              |
| `step.completed`           | run, in a step         | `stepIndex`                                                                                                                              |
| `step.failed`              | run                    | `code`, `message`, `stepIndex`, and optional `retriable`                                                                                 |
| `context.compacted`        | run                    | `substitutions`, `runId`                                                                                                                 |
| `model.response.completed` | run, in a step         | `stopReason`, `usage`, `deltaCount`, and optional `firstTokenAt`, `lastTokenAt`                                                          |
| `model.response.failed`    | run, in a step         | `code`, `message`, `parts`, `deltaCount`, and optional `retriable`, `usage`, `firstTokenAt`, `lastTokenAt`                               |
| `model.output.delta`       | none, sent live only   | `anchorId`, `deltaIndex`, `text`                                                                                                         |
| `tool.call.requested`      | run, for one tool call | `name`, `arguments`, and optional `candidateIds`                                                                                         |
| `tool.call.authorized`     | run, for one tool call | `decidedBy`                                                                                                                              |
| `tool.call.denied`         | run, for one tool call | `code`, `message`, and optional `retriable`                                                                                              |
| `tool.call.started`        | run, for one tool call | `name`                                                                                                                                   |
| `tool.call.completed`      | run, for one tool call | `name`, `result`, `isError`, `durationMs`, `fulfilledBy`, and optional `endTurn`                                                         |
| `tool.call.failed`         | run, for one tool call | `code`, `message`, `name`, `durationMs`, and optional `retriable`, `fulfilledBy`                                                         |

<!-- end generated -->

`tool.call.expired` names its call in `toolCallId`, so a client drops that pending call
when the event arrives. Events in older logs carry no `toolCallId`.

The host's projection drops everything else before it reaches the stream. The prompt
[recipe](./glossary.md#recipe) (`context.assembled`), the request record (`model.request.started`), provider
retries, [slot](./glossary.md#slot) writes, and the deletion mark never go out. Neither do reasoning deltas or
partial tool arguments. Tool arguments are tagged `tool-io` and redacted by default, and a
delta carries no tags to redact by, so `toClientEvent` keeps argument deltas off the
stream entirely.

Some fields never go out either, on events that do. `toClientEvent` builds each payload
from a list of named fields, and a field not on that list is dropped whatever tags a host
reveals. That covers the fields an older log can hold and nothing writes now, such as a
`response` body on `model.response.completed` or a `detail` on `tool.call.completed`.
Revealing `tool-io` shows a tool's result and nothing else.

The dropped events still took their numbers, so a run's `seq` jumps on the client side.
`step.started` at 2 and `model.response.completed` at 5 is normal. A client never treats a
gap in `seq` as loss.

Content rides events as a list of parts, and each part's `kind` says where its bytes are.
An `inline` part holds them in `data`, a `ref` part points at a stored [blob](./glossary.md#blob) by `uri`, and
a `redacted` part means the host withheld them. All three carry `mediaType`, `bytes`,
`hash`, and `tags`. By default a client
sees the user's words and the model's output, and every tool argument and tool result
arrives redacted. [`content-parts.md`](./content-parts.md) has the [tags](./glossary.md#tag).

## Building the tree

A fold is a function that reads events in order and builds up a view, like `reduce` over
an array. The client folds the tree from three durable events and nothing else.

- `message.appended` adds the [node](./glossary.md#node) under `parentNodeId` and moves the head to it. A node
  already in the tree, or a parent the client has never seen, leaves the tree unchanged.
- `branch.created` records that the next message starts a [branch](./glossary.md#branch) at `fromNodeId`. It is
  descriptive, because the fork already shows as a node with two children. Its `reason`
  is `edit`, `regenerate`, `retry`, or `fork`, and the list may grow.
- `path.moved` moves the head to a node that already exists. It appends nothing.

The current path runs from a root down through parents to the head.

Nothing orders events across streams. The answer's `message.appended` travels on the
conversation stream and its `model.response.completed` on the run stream, and either can
arrive first. In a [replay](./glossary.md#replay), the reference host sends the conversation's events before the
run's.

An assistant message with `fromToolCall` set has no model response at all. A tool's
result wrote it, so no deltas come before it and no `model.response.completed` follows.
The client folds it like any other message.

## Provisional state

Two things are in flight until a durable event settles them.

**Streamed text.** Each `model.output.delta` carries `anchorId`, `deltaIndex`, and
`text`. The client joins the text per `anchorId` in arrival order. `anchorId` names an
event the client never receives, so it is only a grouping key. A gap in `deltaIndex`
means a delta was dropped or merged, and both are legal. The streamed text for a [step](./glossary.md#step)
clears when `model.response.completed` or `model.response.failed` arrives with the same
`runId` and `stepId`.

Those two events travel on the run stream, so a client watching only the conversation
never sees them. The reference client watches the run while it is active for that reason.
Deltas reach every connection to the conversation either way.

The answer's message often lands before the event that clears its deltas. The reference
client shows both for that moment, and a client may instead hide the streamed text once
the message lands.

**Pending tool calls.** A call becomes pending at `tool.call.requested`, and its status
follows `started` and `completed`. It stays pending until a tool-role message naming its
`toolCallId` lands in the tree. The assistant message that asked for the call does not
settle it, because that is exactly when a client shows "waiting for you" on a client-side
tool. `tool.call.denied` and `tool.call.failed`
settle a call at once, because no result message follows them.

## Following a run

The 202 from `POST /conversations/{id}/messages` carries the new `runId`, and the client
reconnects watching it. A client that did not start the run, such as a reloaded page,
finds it through `run.status.changed` markers on the conversation stream. Each one names a
run and its status: `running`, `paused`, or `finished`. The reference client reads only
the last marker of a replay, after `caught-up`, so a long history does not set off one
reconnect per old run.

A run ends with `run.completed` or `run.failed`. A cancelled run ends with `run.failed`
and code `cancelled`, and `run.cancelled` has no writer today. Once the run ends, the
client stops watching it.

A client-side tool pauses the run. `run.paused` names the call, and a `paused` marker
names it on the conversation stream. The client answers with
`POST /runs/{runId}/tool-result`, and the run resumes on the same stream.

## Reconnecting

A dropped connection costs nothing durable. The client reconnects with its two positions,
and the host sends only what is newer. The rules:

- **One position per stream, from the event's `seq`.** A durable event with no `runId`
  moves the conversation position. One with the watched run's `runId` moves the run
  position. An event from any other run moves nothing.
- **A new run starts its position at zero.** Watching a different run, or none, resets
  the run position and keeps the conversation one.
- **Drop the second copy of an id.** Delivery is at-least-once, so a resend is legal.
  The positions already stop most replays, so the reference client remembers only the
  last 1,024 ids.
- **Throw away everything provisional on every new connection, the first one included.**
  Deltas never replay. Text streamed before the drop may have missed pieces, and the
  pieces sent while the client was away are gone.

The last rule has a visible cost. After a reconnect, streamed text restarts at whatever
delta arrives next, so a client may show only the end of an answer until the durable
message lands. The fixture `reconnect-mid-run` records exactly this. A `deltaIndex` above
0 on the first delta for an anchor tells the client it joined part way.

A host may also send an eager echo: a copy of a durable event pushed out the moment it is
created, before its write is on disk. It carries the same `id`, so the duplicate rule
absorbs the durable copy. An echo is provisional until that copy lands. The reference
host sends no echoes today.

## Writing, and the head guard

<!-- generated: client-routes. Run pnpm docs:generate to update it, never edit it by hand. -->

| Route                                   | Request fields                                       | Success                                     | Head guard |
| --------------------------------------- | ---------------------------------------------------- | ------------------------------------------- | ---------- |
| `POST /conversations/{id}/messages`     | `text`, `expectedHeadNodeId`, and optional `agent`   | 202 `runId`, `head`, `seq`                  | yes        |
| `POST /conversations/{id}/branches`     | `text`, `expectedHeadNodeId`, `fromNodeId`, `reason` | 200 `head`, `seq`                           | yes        |
| `POST /conversations/{id}/path`         | `toNodeId`, `expectedHeadNodeId`                     | 200 `head`, `seq`                           | yes        |
| `POST /conversations/{id}/deletion`     | `reason`                                             | 200 `seq`                                   | no         |
| `POST /runs/{runId}/tool-result`        | `conversationId`, `toolCallId`, `result`             | 202 `runId`                                 | no         |
| `POST /runs/{runId}/cancel`             | none                                                 | 202 `runId`                                 | no         |
| `GET /runs/{runId}?conversationId={id}` | none                                                 | 200 `runId`, `finished`, `pausedToolCallId` | no         |

<!-- end generated -->

Every route that moves the head takes `expectedHeadNodeId`: the head the client believes
is current, or `null` to claim the conversation is empty. The key is required either way.
When another tab or device moved the head first, the host refuses the write with
`409 {"error":"stale-head","actualHead":...}`. Nothing was written. The client adopts
`actualHead` and lets the user decide. It never resends the user's text by itself,
because the user wrote it against a conversation that has since changed.

The 202 from a send carries the new head, so a quick second write need not wait for the
stream to deliver it.

A send may carry `agent`, the agent the message is for, on a host that serves several. The
first message of a new conversation binds the conversation to that agent, and a send that
leaves it out gets the host's default agent. A send for a conversation of another agent
gets `409 {"error":"other-agent","agent":...}`, where `agent` names the conversation's
agent, or `null` for one with no binding. Nothing was written, and resending the same
request cannot succeed. The branch, path and tool-result routes give the same 409 for a
conversation of an agent the host does not serve
([`serving-several-agents.md`](./serving-several-agents.md)).

A write to a deleted conversation gets `410 {"error":"deleted"}`, and retrying cannot fix
it. Other refusals carry a short `error`: `not-running` from a cancel, `no-such-run` from
`GET /runs/{runId}`, and `already-running` from a tool result sent to a run that is
still going.

## Deletion

Nothing on the stream says a conversation was deleted. The client projection drops
`conversation.deletion.marked`, so the stream stays open and silent. A run that was going
fails with code `conversation-deleted`, and its answer never lands. No `finished` marker
follows, because the conversation takes no more writes. The client learns of the deletion
from the 410 its next write gets. The fixture `deletion` records this.

## What a client must and must not assume

A client must:

- Send `Whorl-Protocol: 1` on every request and stream connection, and treat a 406 as
  final. It stops reconnecting and tells the user to update when `supported` is all
  newer versions.
- Ignore event types and fields it does not recognize, and keep a branch point whose
  `reason` it does not know.
- Drop a second copy of any event id, and build the tree from durable events alone.
- Save its positions from each event's `seq`, and reset its provisional state on every new
  connection.
- Send `expectedHeadNodeId` on every head-moving write, and handle 409 and 410.
- Treat `ref` content as something to fetch, and `redacted` content as present but
  withheld.

A client must not assume:

- That deltas arrive, arrive once, or arrive in a gapless run of `deltaIndex`.
- Any order between the conversation stream and a run stream.
- That `seq` values are consecutive on its side.
- That `causedBy` names an event it will receive.
- That a run ends with `run.cancelled`, or that a stream announces a deletion.

## The fixtures

Each fixture is one conversation as a client sees it. Its `protocol` field names the
version it proves, which the client sends as `Whorl-Protocol` on every connection. Every
`caught-up` frame in it repeats that version. It lists connections in order.
Each connection carries the `request` the client must send, given the run it watches,
the `frames` in arrival order, and `checkpoints`. Each checkpoint names how many frames
have been read and the state expected then: the full tree, the current path, the
provisional deltas and tool calls, and the two positions.

A conforming client replays each connection in order. It watches the named run, checks its
own query against `request`, and resets its provisional state. Then it turns each frame
back into SSE text, reads it with its own parser, folds it in, and compares its state at
every checkpoint. `protocol-fixtures.test.ts` does exactly this with whorl-browser's own
code.

| Fixture              | What it shows                                                                |
| -------------------- | ---------------------------------------------------------------------------- |
| `simple-turn`        | An empty conversation, a send, the switch to watching the run, the answer    |
| `tool-call`          | A host-side tool, then a client-side tool that pauses the run until answered |
| `tool-ends-turn`     | A tool result that ends the run with the host's text, after one model call   |
| `branch-and-switch`  | An edit that forks the tree, then a switch back, all from a replay           |
| `reconnect-mid-run`  | Two drops while streaming, lost and dropped deltas, and a duplicate frame    |
| `interrupted-stream` | A cancel mid-answer, leaving an assistant message marked `interrupted`       |
| `deletion`           | A deletion mid-run, with a silent stream and a run failed for that reason    |

## Open issues

- Deletion signal on the stream ([#19](https://github.com/rrharvey/whorl/issues/19))
- Argument deltas for revealed tool input ([#21](https://github.com/rrharvey/whorl/issues/21))
- Echoes in the client tree ([#22](https://github.com/rrharvey/whorl/issues/22))
