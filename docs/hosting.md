# Hosting

Three packages put whorl in front of real users. `whorl-http` is the runtime server: it
turns the conversation commands and the turn loop into eight HTTP routes, streams events
to connected clients, and redacts everything on the way out through `whorl-client`, so
the browser only ever sees what the least-trusted consumer may see. `whorl-browser` is
the matching client library: it connects to that server, rebuilds the conversation tree
from the event stream, tracks in-flight work like streaming tokens and pending tool
calls, and survives disconnects by resuming from its last position. `whorl-agent` is the
shortest path to a running agent: one `createAgent()` call turns a prompt, a model, and
some tools into the configuration a host needs, and
[`start-here.md`](./start-here.md) walks through it.

The design stance behind all three: the server holds no conversation state of its own.
Every route is a thin skin over a command or a run, every answer the client renders comes
from reading the same log everything else reads, and a client that reconnects rebuilds
from events instead of asking for a snapshot. The routes that start model work answer as
soon as their one write is durable and let the stream carry the rest, because a turn can
take a while and holding an HTTP request open for it buys nothing.

One honest limit: the HTTP host ships with no authentication. A caller
supplies `tenantId` and `principal` in the request, trusted as-is, which matches the
storage layer's own "single-user development and test" scope.

## The eight routes

| Route                              | What it does                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `POST /conversations/:id/messages` | Appends a user message at `expectedHeadNodeId` and starts a turn. Answers when the message write is durable; the run streams |
| `POST /conversations/:id/branches` | Creates a branch: edit, regenerate, retry, or fork                                                                           |
| `POST /conversations/:id/path`     | Moves the head without appending: a rewind or a branch switch                                                                |
| `POST /conversations/:id/deletion` | Marks the conversation deleted ([`deleting-a-conversation.md`](./deleting-a-conversation.md))                                |
| `GET /conversations/:id/stream`    | The live event stream, over server-sent events                                                                               |
| `POST /runs/:id/tool-result`       | Submits a client-side tool's answer; `resumeTurn` continues the run                                                          |
| `POST /runs/:id/cancel`            | Cancels a running turn                                                                                                       |
| `GET /runs/:id`                    | Reads one run's events back                                                                                                  |

Two routes start model work (`messages`, `tool-result`) and neither waits for the run:
each responds as soon as the one write it is responsible for is on disk. Three routes are
one conversation command each (`branches`, `path`, `deletion`), and each command's write
is durable before the route answers, so nothing is left in flight.

Every write route carries the head guard from
[`surviving-a-crash.md`](./surviving-a-crash.md): a stale `expectedHeadNodeId` gets a 409
with the actual head in the body, and the client refreshes instead of landing a message
on an abandoned branch. The two write routes also read a `traceparent` header, adopting
an inbound trace id unchanged after strict validation, so a host's own request tracing
and whorl's sampling agree about which trace a request belongs to
([`diagnostics.md`](./diagnostics.md)).

## What goes down the stream

The stream route serves two kinds of event and a client subscribes to what it needs.
Durable events arrive redacted: every event passes through `whorl-client`'s
`toClientEvent`, which strips content whose tags the client may not see (`revealTags` is
the setting), so the stream can be handed to a browser without the server trusting it.
Transient events, token deltas and partial tool arguments, ride the same connection
through the delta broadcaster (`DeltaBus`), keyed by conversation, and may be dropped or
merged. Everything they carry reappears in a durable event.

Reconnecting is resume, never replay-from-zero. The client sends its last-seen position
per stream, and the server sends only what is newer. The details, including how eager
echoes and dropped deltas reconcile, are in
[`event-log.md`](./event-log.md#reconnecting-mid-run).

A client written in another language builds against
[`client-protocol.md`](./client-protocol.md). It covers the frames, the resume rules, the
head guard, and what a client may assume. It also points at a JSON Schema for every event
and HTTP body, and at recorded fixtures a client can replay to prove it matches
`whorl-browser`.

Inside the server, one `StreamHub` per process follows the streams
([`scaling.md`](./scaling.md)), and a writer pool holds each conversation's writer while
requests for it keep arriving. A writer held forever is memory that grows with every
conversation the node has ever seen, so the pool closes idle ones, and reopening costs a
replay of the stream.

## The browser client

`createConversationClient({baseUrl, tenantId, conversationId, principal})` returns a
plain `getState`/`subscribe` object with methods, no UI framework assumed, which is what
a React or Solid adapter wraps.

It maintains three layers of state, and the layering is the design:

- **The tree.** A fold over the durable client events, the same shape the server-side
  conversation fold produces: nodes, branches, the current path, the head. This is the
  transcript a UI renders.
- **Provisional progress.** Streaming text the model has produced so far, and tool calls
  that have been requested but whose outcome is not yet visible in the tree. Both are
  "something in flight, until a durable event says it's done." Deltas clear when the
  durable `model.response.completed` or `model.response.failed` arrives. A pending tool
  call clears only when its result is actually visible in the rendered tree, which is
  what a "pending tool calls" list should track.
- **Connection status.** `connecting`, `live`, `reconnecting`, or `closed`, so a UI can
  say honestly whether what it shows is current.

On reconnect, the provisional layer resets and rebuilds, because deltas are allowed to
have been dropped, and the tree layer resumes from its cursor. The client's writes go
through the same routes as anyone's, carrying `expectedHeadNodeId`, and a 409 surfaces as
a typed `StaleHeadConflict` the UI can turn into "this conversation moved, refresh."

## The agent package

`whorl-agent` exists because wiring a host by hand takes about 900 lines
([`examples/chat`](../examples/chat) is those lines, commented) and most agents want the
same wiring. `createAgent(options)` takes a renderer, an adapter, a model, a system
prompt, and tools, and returns the database handle plus the host options that
`whorl-serve` or `createHttpHost` consume. `tool()` wraps a name, a description, a JSON
schema, and a function into a declaration. `effectful` and `honorsIdempotencyKey` carry
the crash-safety answers from [`events-reference.md`](./events-reference.md).

Its defaults are chosen for a laptop: the database lands at `data/agent.db`, the budget
limit at 200,000 estimator units, sampling at modest output, and `systemPromptVersion` at
`'agent@1'`, which you bump whenever the prompt text changes so old runs stay tellable
from new ones. On first start it generates the secret key the keyed hashes need and
writes it beside the database (`data/agent.db.secret-key`), outside the file it protects.
Keep that file, because the hashes of dropped secrets can only be checked while it
exists.

## Still to decide

**Authentication on the runtime routes.** The no-auth stance is right while the reference
driver's own scope is single-user development. The trigger is the first deployment where
the caller of these routes is not the same person who owns the database. What it grows
then, a token, a session, a proxy contract, should be decided against a real deployment
instead of guessed.
