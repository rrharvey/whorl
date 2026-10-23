# Hosting

Three packages put whorl in front of real users. `whorl-http` is the runtime server: it
turns the conversation commands and the turn loop into eight HTTP routes, streams events
to connected clients, and redacts everything on the way out through `whorl-client`, so
the browser only ever sees what the least-trusted consumer may see. `whorl-browser` is
the matching client library: it rebuilds the conversation tree from the event stream,
tracks in-flight work like streaming tokens and pending tool calls, and resumes after a
disconnect. `whorl-agent` turns a prompt, a model,
and some tools into a running agent with one `createAgent()` call, and
[`start-here.md`](./start-here.md) walks through it.

The server holds no conversation state of its own. Every route is a thin skin over a
command or a run, and a client that reconnects rebuilds from events instead of asking for
a snapshot. The routes that start model work answer as soon as their one write is
durable and let the stream carry the rest.

`whorl-http` never reads a tenant or a principal from a request body. A resolver the host
author supplies names the caller, and every read and write is keyed by the tenant it
returns.

Whorl records what the harness observes. What a tool does inside its handler goes in the
host's own store, joined to the log by the run and tool call ids, and a spend cap is the
host's policy.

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

## Mounting the routes

`createHttpHost` returns the routes in two shapes. `host.fetch` is a Web-standard
handler that takes a `Request` and returns a `Response`, for Bun, Deno, Cloudflare
Workers, Hono and anything else built on those types. `host.requestListener` is the same
routes for `node:http` and Express. We wrote the routes once, against `Request` and
`Response`. The Node listener copies each Node request into a `Request` and copies the
`Response` back out, so the two shapes cannot drift apart.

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
log tails and drops the delta subscription, so a closed tab holds nothing open on the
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

Tenant isolation comes from the storage keys. Every stream key carries the tenant id
([`scaling.md`](./scaling.md)), and the host builds each key from the resolved tenant
alone. Tenant A naming tenant B's conversation id reaches an empty conversation of A's own
and never B's. The runs this process has in flight are keyed by tenant too, so A cannot
cancel B's run, and a tool result sent for a run the caller's tenant does not have answers 404.

`insecureLocalDevIdentity()` is a resolver that gives every request one fixed identity
and checks nothing. It is for a laptop, behind localhost, and its name says so.
`whorl-serve` does not use the eight routes at all. It reads the database directly for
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

A search tool reads `context.scope.tenantId` to know which tenant's data to search.
The tenant comes from the resolver, so a handler inherits the same isolation the
storage keys give. A caller cannot name another tenant to a tool, because nothing in a request body
reaches the context.

We passed the run's identity in the context. We did not build a registry per caller.
The loop already holds all four values when it calls a handler, so the context costs
nothing. A registry built per request would put that wiring in every host.

The `path` is the same root-to-head list that assembly and the step settings read.
The user message the turn answers is the last entry with the `user` role. The path
is read when the call starts, so a second call in one step also sees the first
call's result. The loop copies each node, so a handler that changes what it was given
cannot change the next step's prompt. Each part is the part the log recorded. A large
one arrives as a `ref` with a uri, and a secret arrives `dropped`, so a handler
checks `kind` before reading `data`.

A principal can change partway through a run. A client-side tool's answer resumes the
run under the principal of the request that sent the answer. Calls after the resume
see that principal.

## What whorl records and what it leaves to you

Whorl stores what the harness observes, and nothing a tool or host has to hand it. A fact
the turn loop saw happen goes in the log. A fact only a tool or the host could see goes
in the host's own store.

The turn loop observes these, and the log holds them:

- The messages and branches of each conversation.
- The context it assembled for each step.
- Its own model calls, with the request record, usage, latency, retries and failures. A
  compaction is one of these, because it is whorl's own model call on the conversation.
- Each tool call's arguments, the result handed back to the model, its outcome, and how
  long it took.
- The ids that tie these together: tenant, conversation, run, step, tool call, trace and
  principal.

Only a tool or the host observes these, so the host stores them:

- Every call a tool makes to an outside service, such as a model, a search engine or an
  embedding API, with its bodies, usage, cost and timing.
- Why a tool answered as it did, such as the options it weighed and the ones it dropped.
- Timings inside a tool, beyond the end-to-end time whorl already records.
- Every model call the host makes outside a turn, such as a background job.

We removed the parts of whorl that asked a host to hand these over: a spend meter on the
tool context, a `detail` on a tool's result, and a record of model calls made outside any
turn. Each stored a fact the harness never saw, and the host's store already kept such
facts under its own retention and erasure rules.

### The ids are the join keys

A handler receives these with every call, in its `ToolContext`:

| Field            | What it joins to                                                      |
| ---------------- | --------------------------------------------------------------------- |
| `runId`          | The run, and every step and model call in it                          |
| `toolCallId`     | The call's `tool.call.*` events, including the result the model read  |
| `scope`          | The tenant and conversation, which is also the unit of deletion       |
| `principal`      | The host's stand-in id for whoever the run acts for                   |
| `idempotencyKey` | The call's intent record, which stays the same if the call is retried |

A host keeps its own table keyed by these. Take a weather tool that calls a paid forecast
service. Before the call, the handler writes a row to the host's `outside_calls` table
with `run_id`, `tool_call_id`, `tenant_id`, `conversation_id`, the provider and the
request. When the call returns, it fills in the response, the usage and the cost. A report
on one turn reads the run's events from whorl and the rows with the same `run_id` from
the host's table. A call made outside any turn goes in the same table with the run and
tool call columns empty.

**Erasure reaches only what whorl holds.** Destroying a conversation removes its streams
and blobs ([`deleting-a-conversation.md`](./deleting-a-conversation.md)), and it cannot
reach a host's table. A host that deletes a conversation deletes its own rows for that
conversation too.

### A spend cap is host policy

Who pays, how much, over what window, and what an unpriced call counts as are product
decisions, so the host enforces a cap. The metrics projection reports what whorl's own
steps cost ([`metrics.md`](./metrics.md)). The host adds what its own records say the
tools spent, and decides. `priceUsage` and `priceSpend` from `whorl-metrics` price the
host's calls against the same price sheet, so both halves share one currency.

A host checks its cap before a turn starts, in its own code in front of the message
route. Whorl does not stop a turn between steps. A turn's own spend is bounded by its step
limit, and a tool bounds its own outside calls.

An experiment's ceiling in `whorl-eval` follows the same split. It counts harness spend
only ([`eval-experiments.md`](./eval-experiments.md#the-ceiling)).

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

`createConversationClient({baseUrl, conversationId, headers})` returns a plain
`getState`/`subscribe` object with methods, no UI framework assumed, which is what a
React or Solid adapter wraps. The client sends no tenant or principal. `headers` carries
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
same wiring. `createAgent(options)` takes a renderer, an adapter, a model, a system
prompt, and tools, and returns the database handle plus the host options that
`whorl-serve` consumes. `createHttpHost` takes the same options plus a `driver` and an
`identity` resolver. `tool()` wraps a name, a description, a JSON
schema, and a function into a declaration. `effectful` and `honorsIdempotencyKey` carry
the crash-safety answers from [`events-reference.md`](./events-reference.md).

Its defaults are chosen for a laptop: the database lands at `data/agent.db`, the budget
limit at 200,000 estimator units, sampling at modest output, and `systemPromptVersion` at
`'agent@1'`, which you bump whenever the prompt text changes so old runs stay tellable
from new ones. On first start it generates the secret key the keyed hashes need and
writes it beside the database (`data/agent.db.secret-key`), outside the file it protects.
Keep that file, because the hashes of dropped secrets can only be checked while it
exists.

## Open issues

- Per-conversation access in a tenant ([#46](https://github.com/rrharvey/whorl/issues/46))
- Resolver input beyond headers ([#47](https://github.com/rrharvey/whorl/issues/47))
- Request body size cap ([#48](https://github.com/rrharvey/whorl/issues/48))
