# Hosting

Three packages put whorl in front of real users. `whorl-http` is the runtime server: it
turns the [conversation](./glossary.md#conversation) commands and the [turn](./glossary.md#turn) loop into eight HTTP routes, streams [events](./glossary.md#event)
to connected clients, and redacts everything on the way out through `whorl-client`, so
the browser only ever sees what the least-trusted consumer may see. `whorl-browser` is
the matching client library: it connects to that server, rebuilds the conversation tree
from the event stream, tracks in-flight work like streaming tokens and pending tool
calls, and survives disconnects by resuming from its last position. `whorl-agent` is the
shortest path to a running agent: `defineAgent()` turns a prompt, a model, and some tools
into one definition that any host can run, `createAgent()` places it in `whorl-dev`, the
local development UI, and [`start-here.md`](./start-here.md) walks through it.

The design stance behind all three: the server holds no conversation state of its own.
Every route is a thin skin over a command or a [run](./glossary.md#run), every answer the client renders comes
from reading the same log everything else reads, and a client that reconnects rebuilds
from events instead of asking for a snapshot. The routes that start model work answer as
soon as their one write is durable and let the [stream](./glossary.md#stream) carry the rest, because a turn can
take a while and holding an HTTP request open for it buys nothing.

One [host](./glossary.md#host) can serve several named agents over one database, and each conversation is bound
to one of them ([`serving-several-agents.md`](./serving-several-agents.md)).

`whorl-http` never reads a [tenant](./glossary.md#tenant) or a [principal](./glossary.md#principal) from a request body. A [resolver](./glossary.md#resolver) the host
author supplies names the caller, and every read and write is keyed by the tenant it
returns.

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

Every write route carries the [head](./glossary.md#head) guard from
[`surviving-a-crash.md`](./surviving-a-crash.md): a stale `expectedHeadNodeId` gets a 409
with the actual head in the body, and the client refreshes instead of landing a message
on an abandoned branch. The two write routes also read a `traceparent` header, adopting
an inbound trace id unchanged after strict validation, so a host's own request tracing
and whorl's sampling agree about which trace a request belongs to
([`diagnostics.md`](./diagnostics.md#sampling)).

## Mounting the routes

`createHttpHost` returns the routes in two shapes. `host.fetch` is a Web-standard
handler that takes a `Request` and returns a `Response`, for Bun, Deno, Cloudflare
Workers, Hono and anything else built on those types. `host.requestListener` is the same
routes for `node:http` and Express. We wrote the routes once, against `Request` and
`Response`. The [Node](./glossary.md#node) listener copies each Node request into a `Request` and copies the
`Response` back out, so the two shapes cannot drift apart.

<!-- docs-check setup
import { createServer } from 'node:http'
import { createHttpHost, type HttpHostOptions, type IdentityResolver } from '@rrharvey/whorl-http'
declare const options: Omit<HttpHostOptions, 'identity' | 'basePath'>
declare const identity: IdentityResolver
declare const Bun: { serve(options: { fetch: (request: Request) => Promise<Response> }): void }
declare const app: { all(path: string, handler: (c: { req: { raw: Request } }) => Promise<Response>): void }
-->

```ts
const host = createHttpHost({ ...options, identity, basePath: '/whorl' })

Bun.serve({ fetch: host.fetch }) // the whole server
app.all('/whorl/*', (c) => host.fetch(c.req.raw)) // Hono, beside the app's own routes
createServer(host.requestListener).listen(8080) // node:http
```

`basePath` puts the eight routes under a prefix such as `/whorl`, so they can sit beside
a host's own routes on one server. A request outside the prefix answers 404. Leave
`basePath` unset when the server in front strips its own prefix before handing the
request over, as Express's `app.use('/whorl', ...)` does.

The stream route answers at once with a body that the server writes to as events arrive.
The stream stops when the client goes away, which the handler learns two ways. The
request's `signal` aborts, or the server cancels the response body. Either one ends the
log tails and drops the [delta](./glossary.md#delta) subscription, so a closed tab holds nothing open on the
server. Closing the host ends every open stream.

## Which protocol a request speaks

Every request names the client protocol version in a `Whorl-Protocol` header, and today
the only version is 1. The host checks it after matching the route and before the
identity resolver runs. A request with no version, or one the host cannot serve, gets
`406 {"error":"unsupported-protocol","supported":[1]}` and nothing else happens. We
check before identity so an app too old to be served hears "update" and never a
credential error. Every answer carries the header back, and the stream's `caught-up`
frame repeats the version. [`protocol-version.md`](./protocol-version.md) has the rule for
when the number goes up.

## Who is calling

`createHttpHost` requires an `identity` option: a function that takes the request's
method, URL and headers and returns `{tenantId, principal}`. To refuse a request, it
throws `IdentityRejectedError` with 401 for a request that proved no identity, or 403 for
one that proved an identity with no access. We made the option required so a host cannot
go live before someone decides how callers prove who they are.

The resolver never sees the body, because credentials travel in headers and cookies.
How the resolver checks them is the host's choice. A bearer token, a session cookie and a header stamped by a trusted proxy all fit,
and `whorl-http` assumes none of them. The `principal` it returns lands in permanent
records, so it must be a stand-in ID the host issued, never a name or an email. A resolver
that returns an email-shaped principal gets a 500. The caller sent nothing wrong, and the
bug is the host's.

Tenant isolation comes from the storage keys. Every stream key carries the tenant id, and the host builds each key from the resolved tenant
alone. Tenant A naming tenant B's conversation id reaches an empty conversation of A's own
and never B's. The runs this process has in flight are keyed by tenant too, so A cannot
cancel B's run, and a tool result sent for a run the caller's tenant does not have answers 404.

`insecureLocalDevIdentity()` is a resolver that gives every request one fixed identity
and checks nothing. It is for a laptop, behind localhost, and its name says so.
`whorl-dev` does not use the eight routes at all. It reads the database directly for
one local developer, so it needed no resolver.

Before a cross-origin call, a browser sends a preflight: an `OPTIONS` request that asks
permission and carries no credentials. The host answers preflights and unknown paths
before the resolver runs, so the resolver never refuses a request that could not have
proved anything. The cross-origin (CORS) headers allow any origin and list
`Authorization` and `Whorl-Protocol`. They also expose `Whorl-Protocol`, so a page can
read the version the host answered with. That is safe for credentials sent in a header. A browser never attaches
cookies to a request answered with a `*` origin, so another site cannot borrow a
signed-in user's session. A host that authenticates with cookies across origins needs its
own CORS layer in front.

## How big a request can be

`createHttpHost` takes a `maxBodyBytes` option, and it defaults to 1 MiB. A route that
reads a body answers 413 once the body passes the cap, and the host stops reading it. A
`Content-Length` over the cap is refused before a byte is read. A body with no length is
counted as it arrives. We picked 1 MiB because a message, a [branch](./glossary.md#branch) or a tool result needs
far less, and one caller cannot hold much server memory with it.

The cap lives in `whorl-http`. We put it there so a host is safe on the day it first goes
public, whatever server sits in front of it. A proxy in front with its own lower limit
still works, and it simply answers first.

The Node listener hands the body to the routes as a stream and reads nothing ahead. So
the protocol check and the identity resolver run before any of the body arrives, and an
unknown caller cannot make the host buffer a large upload. When a route answers without
reading the whole body, as a 401 or a 413 does, the listener closes the connection after
the answer. Reading the rest only to throw it away would cost the bandwidth the cap is
there to save.

## What a tool handler is told

`createHttpHost` takes one `tools` registry, and that registry serves every turn the
host runs, for every tenant. A handler is one function shared by all of them. So the
turn loop tells each call whose turn it belongs to, in the `ToolContext` it passes
beside the arguments:

| Field       | What it holds                                                                              |
| ----------- | ------------------------------------------------------------------------------------------ |
| `scope`     | `{tenantId, conversationId}`: the resolver's tenant and the conversation the request named |
| `runId`     | The run that asked for the call. A resumed run keeps its first id                          |
| `principal` | The resolver's principal for the request that started or resumed the run                   |
| `path`      | The conversation from its first message to the head, as `{nodeId, role, parts}`            |

A handler answers with a `ToolResult`: the `content` the model reads, and optionally
`isError`, `endTurn` and `slots`. `slots` lists changes to the agent's [slots](./glossary.md#slot), which the
run writes as the model's once the result is on the conversation.
[`configuring-an-agent.md`](./configuring-an-agent.md) shows a tool that opens a note
this way.

A search tool reads `context.scope.tenantId` to know which tenant's data to search.
The tenant comes from the resolver, so a handler inherits the same isolation the
storage keys give. A caller cannot name another tenant to a tool, because nothing in a request body
reaches the context.

We passed the run's identity in the context. We did not build a registry per caller.
The loop already holds all four values when it calls a handler, so the context costs
nothing. A registry built per request would put that wiring in every host.

The `path` is the same root-to-head list that assembly and the [step](./glossary.md#step) settings read.
The user message the turn answers is the last entry with the `user` role. The [path](./glossary.md#path)
is read when the call starts, so a second call in one step also sees the first
call's result. The loop copies each node, so a handler that changes what it was given
cannot change the next step's prompt. Each part is the part the [log](./glossary.md#log) recorded. A large
one arrives as a `ref` with a uri, and a secret arrives `dropped`, so a handler
checks `kind` before reading `data`.

A principal can change partway through a run. A client-side tool's answer resumes the
run under the principal of the request that sent the answer. Calls after the resume
see that principal.

## What whorl records and what it leaves to you

Whorl stores what the harness observes, and nothing a tool or host has to hand it. What a
tool does inside its handler, such as a call to a paid outside service, goes in the host's
own store, keyed by the `runId` and `toolCallId` the handler receives. A spend cap is the
host's policy. [`what-whorl-records.md`](./what-whorl-records.md) covers the split, the
join keys, and how a host adds its own spend to whorl's.

A host with no store for those calls can use the recorder from `whorl-metrics`. A
production host creates it with a durable store, such as `PostgresHostRecordStore`, and
the handlers wrap each outside call in `recorder.record(context, ...)`.
[`host-records.md`](./host-records.md) covers the recorder and its stores.

## What goes down the stream

The stream route serves two kinds of event and a client subscribes to what it needs.
Durable events arrive redacted: every event passes through `whorl-client`'s
`toClientEvent`, which strips content whose tags the client may not see (`revealTags` is
the setting), so the stream can be handed to a browser without the server trusting it.
Transient events, token deltas and partial tool arguments, ride the same connection
through the delta broadcaster (`DeltaBus`), keyed by conversation, and may be dropped or
merged. Everything they carry reappears in a durable event.

Reconnecting is resume, never replay-from-zero. The client sends its last-seen position
per stream, and the server sends only what is newer. The details are in
[`event-log.md`](./event-log.md#reconnecting-after-a-dropped-connection).

A client written in another language builds against
[`client-protocol.md`](./client-protocol.md). It covers the frames, the resume rules, the
head guard, and what a client may assume. It also points at a JSON Schema for every event
and HTTP body, and at recorded fixtures a client can replay to prove it matches
`whorl-browser`.

Inside the server, one process holds each conversation's writer while requests for it
keep arriving. With `idleWriterSweepMs` set, the host closes writers nobody has used for
that long, to save memory. Reopening one costs a [replay](./glossary.md#replay) of its stream. Running the host
on several machines, and routing each conversation to one of them, is covered in
[`running-on-several-machines.md`](./running-on-several-machines.md).

A [projection](./glossary.md#projection) the host runs has the same shape of cost. Each conversation passed to
`followConversation` keeps a discovery loop and subscriptions to its streams until the
host lets go of it. Calling `followConversation` on every request is safe, because a
conversation already followed starts nothing new. A host calls `unfollowConversation`
when a conversation goes quiet, on an idle timer of its own, and the [checkpoints](./glossary.md#checkpoint) it
leaves let the next follow resume
([`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md#following-and-letting-go-of-a-conversation)).
The diagnostics reader from `createDiagnosticsReader` has the same pair of methods.

## The browser client

`createConversationClient({baseUrl, conversationId, headers})` returns a plain
`getState`/`subscribe` object with methods, no UI framework assumed, which is what a
React or Solid [adapter](./glossary.md#adapter) wraps. The client sends no tenant or principal. `headers` carries
the credential the server's resolver reads, and it can be a function, which the client
calls again before every request and every stream reconnect so a refreshed token takes
effect. The client sets `Whorl-Protocol` on every request itself. The stream is a `fetch` read by
hand, because the browser's built-in `EventSource` cannot set headers. A refused stream
reaches `onError` as a `WhorlHttpError` with the status, and the client retries it like a
dropped connection. A 406 is the exception, because no retry can fix it. The client stops
reconnecting, sets `connectionStatus` to `closed`, and puts an `UnsupportedProtocolError`
in the state's `unsupportedProtocol` field.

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
same wiring. `defineAgent` describes the whole agent in one place: the model, the
prompt, the tools, the slots with their resolvers, the [hooks](./glossary.md#hook), and the [guardrail](./glossary.md#guardrail).
`agentRunOptions(definition, { renderer, adapter })` returns the agent's share of the
arguments to `createHttpHost`, and the host spreads it in beside its own driver,
identity resolver and secret key. `tool()` wraps a name, a description, a JSON schema,
and a function into a declaration. `effectful` and `honorsIdempotencyKey` carry the
crash-safety answers from [`event-types.md`](./event-types.md).
[`configuring-an-agent.md`](./configuring-an-agent.md) covers every field, a worked
example with slots, and how `whorl-dev`, this host, and an eval each place a definition.

Its defaults are chosen for a laptop: the database lands at `data/agent.db`, the budget
limit at 200,000 [estimator](./glossary.md#estimator) units, sampling at modest output, and `systemPromptVersion` at
`'agent@1'`, which you bump whenever the prompt text changes so old runs stay tellable
from new ones. On first start `createAgent` generates the secret key the keyed hashes
need and writes it beside the database (`data/agent.db.secret-key`), outside the file it
protects. Keep that file, because the hashes of dropped secrets can only be checked
while it exists.

## Open issues

- Per-conversation access in a tenant ([#46](https://github.com/rrharvey/whorl/issues/46))
- Resolver input beyond headers ([#47](https://github.com/rrharvey/whorl/issues/47))
