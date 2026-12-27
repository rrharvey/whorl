# Hosting

<!-- covers: packages/whorl/src/http/** packages/whorl/src/browser/** packages/whorl/src/agent/index.ts packages/react/src/** examples/web-host/** -->

This page covers running a Whorl agent on a server that real users reach from a browser.
Three parts of the `@rharvey/whorl` package do the work:

- **`@rharvey/whorl/http`** is the server. `createHttpHost` gives you HTTP routes that take a
  message, run a [turn](./glossary.md#turn) and stream its [events](./glossary.md#event) back. It strips each event first, so
  a browser never sees a system prompt or a tool's result.
- **`@rharvey/whorl/browser`** is the matching client library. It connects to that server,
  rebuilds the [conversation](./glossary.md#conversation) from the events, tracks streamed text and waiting tool calls,
  and picks up where it left off after a dropped connection.
- **`@rharvey/whorl`** itself holds `defineAgent()`, which describes your agent once so the
  server and the `whorl-dev` development UI run the same one.
  [Agent settings](./configuring-an-agent.md) lists its fields.

The server holds no conversation state that matters. Everything a client shows comes from
the [log](./glossary.md#log), so a server can restart, and a client that reconnects reads the events it
missed. A route that starts a turn answers as soon as its one write is on disk, and the
event [stream](./glossary.md#stream) carries the rest, because a turn can take longer than a request should stay
open.

One [host](./glossary.md#host) can serve several named agents over one database, and each conversation is bound
to one of them ([`serving-several-agents.md`](./serving-several-agents.md)).

`@rharvey/whorl/http` never reads a [tenant](./glossary.md#tenant) or a [principal](./glossary.md#principal) from a request body. You supply a
function, the identity resolver, that says who is calling, and every read and write is keyed by the tenant it
returns.

**Users who share a tenant can open each other's conversations unless you set `canAccess`.**
Read [`access-control.md`](./access-control.md) before you serve real users.

## The routes

| Route                              | What it does                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /conversations`               | Lists the caller's conversations, most recent first ([`access-control.md`](./access-control.md#the-history-list))            |
| `POST /conversations/:id/messages` | Appends a user message at `expectedHeadNodeId` and starts a turn. Answers when the message write is durable; the run streams |
| `POST /conversations/:id/branches` | Creates a branch: edit, regenerate, retry, or fork                                                                           |
| `POST /conversations/:id/path`     | Moves the head without appending: a rewind or a branch switch                                                                |
| `POST /conversations/:id/deletion` | Marks the conversation deleted ([`deleting-a-conversation.md`](./deleting-a-conversation.md))                                |
| `GET /conversations/:id/stream`    | The live event stream, over server-sent events                                                                               |
| `POST /conversations/:id/blobs`    | Stores one uploaded file for a message to name ([`images-and-files.md`](./images-and-files.md))                              |
| `GET /conversations/:id/blobs`     | Serves a stored file back to a caller who can see the message that names it                                                  |
| `POST /runs/:id/tool-result`       | Submits a [client-side tool](./client-side-tools.md)'s answer; `resumeTurn` continues the run                                |
| `POST /runs/:id/tool-decision`     | Approves or declines a [call that waits for approval](./approving-tool-calls.md); `resumeTurn` continues the run             |
| `POST /runs/:id/cancel`            | Stops a run that is working, or one paused on a call when the body names its `conversationId`                                |
| `GET /runs/:id`                    | Reads one run's events back                                                                                                  |

Three routes start model work (`messages`, `tool-result`, `tool-decision`) and none waits for
the run: each responds as soon as the one write it is responsible for is on disk. Three routes are
one conversation command each (`branches`, `path`, `deletion`), and each command's write
is durable before the route answers, so nothing is left in flight.

`messages`, `branches` and `path` take an `expectedHeadNodeId`, the message the client believes
is newest. When the conversation's [head](./glossary.md#head) has moved on, the host answers 409 with the real
head, and the client refreshes instead of adding a message to a branch nobody is on
([Races on the head](./crash-recovery.md#races-on-the-head)). The other routes need no such
check, because they name a run or the whole conversation.

Every route that writes an event reads the `traceparent` header, the standard way one service
passes its trace id to the next. Whorl uses a valid id as it stands, so your own request
tracing and Whorl's records name the same trace
([`diagnostics.md`](./diagnostics.md#sampling)).

## After a crash

A server that dies in the middle of a turn leaves that turn open in the log. `whorl-dev` closes
such turns for you. `createHttpHost` does not, so your own code has to call `recoverRuns` for
each conversation it affects, before a new turn runs there.
[Recovering after a crash](./crash-recovery.md#recovering-after-a-crash) shows what it does and
how to carry a turn on.

## Mounting the routes

`createHttpHost` returns the routes in two shapes. `host.fetch` is a Web-standard
handler that takes a `Request` and returns a `Response`, for Bun, Deno, Cloudflare
Workers, Hono and anything else built on those types. `host.requestListener` is the same
routes for `node:http` and Express. The Node.js listener wraps the same handler, so the two shapes
cannot drift apart.

<!-- docs-check setup
import { createServer } from 'node:http'
import { createHttpHost, type HttpHostOptions, type IdentityResolver } from '@rharvey/whorl/http'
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

`basePath` puts the routes under a prefix such as `/whorl`, so they can sit beside
a host's own routes on one server. A request outside the prefix answers 404. Leave
`basePath` unset when the server in front strips its own prefix before handing the
request over, as Express's `app.use('/whorl', ...)` does.

The stream stops when the client goes away or the host closes, so a closed tab holds
nothing open on the server.

## Which protocol a request speaks

Every request names the client protocol version in a `Whorl-Protocol` header, and today
the only version is 1. The host checks it after matching the route and before the
identity resolver runs. A request with no version, or one the host cannot serve, gets
`406 {"error":"unsupported-protocol","supported":[1]}` and nothing else happens. An app too old to be served hears "update", never a
credential error. Every answer carries the header back, and the stream's `caught-up`
frame repeats the version. [`protocol-version.md`](./protocol-version.md) has the rule for
when the number goes up.

## Who is calling

`createHttpHost` requires an `identity` option: a function that takes the request's
method, URL and headers and returns `{tenantId, principal}`. To refuse a request, it
throws `IdentityRejectedError` with 401 for a request that proved no identity, or 403 for
one that proved an identity with no access. The option is required, so a host cannot
go live before someone decides how callers prove who they are.

The resolver never sees the body, because credentials travel in headers and cookies.
A bearer token, a session cookie and a header stamped by a trusted proxy all fit. The `principal` it returns lands in permanent
records, so it must be a stand-in ID the host issued, never a name or an email. A resolver
that returns an email-shaped principal gets a 500, because the bug is the host's.

Tenant isolation comes from the storage keys. Every stream key carries the tenant id, and the host builds each key from the resolved tenant
alone. Tenant A naming tenant B's conversation id reaches an empty conversation of A's own
and never B's. The runs this process has in flight are keyed by tenant too, so A cannot
cancel B's run, and a tool result sent for a run the caller's tenant does not have answers 404.

`insecureLocalDevIdentity()` is a resolver that gives every request one fixed identity
and checks nothing. It is for a laptop, behind localhost, and its name says so.
`whorl-dev` does not use these routes at all. It reads the database directly for
one local developer, so it needed no resolver.

The host answers browser preflight requests and unknown paths before the resolver runs.

### Users inside one tenant

The tenant is the only wall the host builds by itself. With no `canAccess` option, every user
of a tenant can read, write and delete every conversation in it, given its id. Leave it that
way only when each tenant is one person, or a group that shares everything.

Otherwise pass `canAccess`, a function the host asks about every request for a conversation.
`canAccess: startedByCaller` keeps each conversation to the person who started it.
[`access-control.md`](./access-control.md) shows each setup, what the function is told, and
what to check before you go live.

## Which pages can call the host

By default only pages served from the host's own origin can call it from a browser. The
host sends no cross-origin (CORS) headers, so a browser refuses a page on any other site.
That default keeps a host on localhost safe, because a website the user has open cannot
reach it ([0065](./decisions/0065-the-http-host-is-same-origin-by-default.md)).

The `allowedOrigins` option on `createHttpHost` opens the host to other pages:

- **A list of origins**, such as `['https://app.example.com']`, lets those pages in with
  cookies. The host names the caller's origin back with `Access-Control-Allow-Credentials:
true`. Use it when callers sign in with cookies.
- **`'*'`** lets a page on any origin in, and the browser sends no cookies. Use it when
  callers prove who they are with a token in the `Authorization` header.

Each entry is a plain origin: a scheme, a host and an optional port. An entry with a path,
or one that is not a URL, throws a `TypeError` when the host is created. Every answer to
a host with a list carries `Vary: Origin`, so a cache never hands one origin's answer to
another. The headers a page may send include `Authorization` and `Whorl-Protocol`.
[`SECURITY.md`](../SECURITY.md) lists the limits a host should know before it serves real
users.

## How big a request can be

`createHttpHost` takes a `maxBodyBytes` option, and it defaults to 1 MiB. A route that
reads a body answers 413 once the body passes the cap, and the host stops reading it. A
`Content-Length` over the cap is refused before a byte is read. A body with no length is
counted as it arrives. A message, a [branch](./glossary.md#branch) or a tool result needs far less, and one
caller cannot hold much server memory with it. The cap lives in `@rharvey/whorl/http`, so a host is
safe on the day it first goes public. The protocol check and the identity resolver run
before any of the body is read, and a route that answers early closes the connection.

## What a tool handler is told

`createHttpHost` takes one `tools` registry, and that registry serves every turn the
host runs, for every tenant. A handler is one function shared by all of them. So the
turn loop tells each call whose turn it belongs to, in the `ToolContext` it passes
beside the arguments:

| Field            | What it holds                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `toolCallId`     | The id of this call                                                                        |
| `idempotencyKey` | The key that stays the same when this call runs again after a crash                        |
| `signal`         | Aborts when the run is cancelled or a time limit runs out                                  |
| `stepIndex`      | Which step of the run asked for the call, counting from 0                                  |
| `scope`          | `{tenantId, conversationId}`: the resolver's tenant and the conversation the request named |
| `runId`          | The run that asked for the call. A resumed run keeps its first id                          |
| `principal`      | The resolver's principal for the request that started or resumed the run                   |
| `path`           | The conversation from its first message to the head, as `{nodeId, role, parts}`            |
| `host`           | The resolver's `hostContext` for the request, or `undefined` when it returned none         |

A handler answers with a `ToolResult`: the `content` the model reads, and optionally
`isError`, `files`, `endTurn` and `slots`. `files` holds images or files for the model
([`images-and-files.md`](./images-and-files.md)), and `endTurn` ends the turn with the tool's
own text ([`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md)). `slots` lists changes to the agent's [slots](./glossary.md#slot), which the
run writes as the model's once the result is on the conversation.
[`configuring-an-agent.md`](./configuring-an-agent.md) shows a tool that opens a note
this way.

A search tool reads `context.scope.tenantId` to know which tenant's data to search.
The tenant comes from the resolver, so a handler inherits the same isolation the
storage keys give. A caller cannot name another tenant to a tool, because nothing in a request body
reaches the context.

The `path` is every message from the first to the newest on the current branch, the same
list the [step](./glossary.md#step) settings read.
The user message the turn answers is the last entry with the `user` role. The [path](./glossary.md#path)
is read when the call starts, so a second call in one step also sees the first
call's result. Calls that ran at the same time all read the path from before them
([Running tool calls at the same time](./running-tools-at-once.md#what-a-handler-sees)). Each part is the part the [log](./glossary.md#log) recorded. A large
one arrives as a `ref` with a uri, and a secret arrives `dropped`, so a handler
checks `kind` before reading `data`.

A principal can change partway through a run. A client-side tool's answer, or a decision
on a call that waits for approval, resumes the run under the principal of the request that
sent it. Calls after the resume see that principal, and the `tool.call.authorized` or
`tool.call.denied` a decision writes names it as the person who decided.

### Handing tools your own values

A handler often needs something the ids alone do not give it, such as a database handle
or the signed-in user's record. The resolver can return it as `hostContext` beside the
tenant and principal, and every tool, hook and guardrail of the turns that request starts
or resumes reads it as `host`. Whorl never writes it to the log, so it may hold a live
connection or private data.

<!-- docs-check setup
import type { IdentityResolver } from '@rharvey/whorl/http'
declare function verifySession(headers: Headers): Promise<{ tenant: string; user: string }>
declare const db: { forTenant(tenant: string): unknown }
-->

```ts
const identity: IdentityResolver = async ({ headers }) => {
  const session = await verifySession(headers)
  return {
    tenantId: session.tenant,
    principal: session.user,
    hostContext: { db: db.forTenant(session.tenant) },
  }
}
```

To have the type checker hold every piece to the same shape, name it once:
`defineAgent<NotesHost>(...)` for the definition, `tool<NotesHost>(...)` for each tool,
and `ProposalHookContext<NotesHost>` or `GuardrailInput<NotesHost>` in a hook or
guardrail. `startConversation` then refuses a call with no `hostContext`. `runTurn` takes
`hostContext` directly, and `whorl-dev` takes one fixed value from its config.

## What Whorl records and what it leaves to you

What a tool does inside its handler, such as a call to a paid outside service, goes in
the host's own store, keyed by the `runId` and `toolCallId` the handler receives.
[`what-whorl-records.md`](./what-whorl-records.md) covers the split, and
[`host-records.md`](./host-records.md) covers the recorder a host can use for it.

## What goes down the stream

The stream carries two kinds of event. Durable events pass through `@rharvey/whorl/client`'s
`toClientEvent`, which strips content whose tags the client may not see, so the stream can
go to a browser. A tool's results never go out. Its arguments go out when a person has to
answer the call, or when the tool sets `showArguments`
([Choose what the person sees](./approving-tool-calls.md#choose-what-the-person-sees)). Pieces of streamed text ride the same
connection and may be dropped or merged, because the finished reply arrives as a durable
event. Partial tool arguments and the model's reasoning never go out.

A client that reconnects sends its last position on each stream, and the server sends
only what is newer ([`event-log.md`](./event-log.md#reconnecting-after-a-dropped-connection)).

A client written in another language builds against
[`client-protocol.md`](./client-protocol.md). It has a JSON Schema for every event and body, and
recorded fixtures a client can check itself against.

With `idleWriterSweepMs` set, the host closes conversation writers nobody has used for
that long, to save memory. [`running-on-several-machines.md`](./running-on-several-machines.md)
covers running the host on several machines.

The host also runs [projections](./glossary.md#projection) such as metrics and audit, given as
its `projections` option. It follows each conversation while somebody is writing to it, and
lets go on the same idle sweep
([`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md#running-metrics-and-audit-on-the-http-host)).

## The browser client

`createConversationClient({baseUrl, conversationId, headers})` returns a plain
`getState`/`subscribe` object with methods, no UI framework assumed. In a React app, use
the `useConversation` hook from `@rharvey/whorl-react`, which wraps it and handles connecting and
cleanup ([`react.md`](./react.md)). For another framework, write a small adapter over the object yourself. The entry loads no Node module, so a page can take it through a bundler or
straight from the package's built files with an import map. The client sends no tenant or principal. `headers` carries
the credential the server's resolver reads, and it can be a function, which the client
calls again before every request and every stream reconnect so a refreshed token takes
effect. The client sets `Whorl-Protocol` on every request itself. A refused stream
reaches `onError` as a `WhorlHttpError` with the status, and the client retries it like a
dropped connection. A 406 is the exception, because no retry can fix it. The client stops
reconnecting, sets `connectionStatus` to `closed`, and puts an `UnsupportedProtocolError`
in the state's `unsupportedProtocol` field. A 403 from `canAccess` stops it the same way, with
an `AccessDeniedError` in `accessDenied`.

`listConversations({baseUrl, headers})` fetches a page of the signed-in user's conversations for
a history list. Each row has a `preview` and dates. Pass a page's `nextCursor` back as
`cursor` for the next one, until a page has none. In React, `useConversationList` does this for you.

It keeps three layers of state:

- **The tree.** A fold over the durable client events, the same shape the server-side
  conversation fold produces: nodes, branches, the current path, the head. This is the
  transcript a UI renders.
- **Provisional progress.** Streamed text so far, and tool calls whose result is not in
  the tree yet. Text clears when `model.response.completed` or `model.response.failed`
  arrives. A pending tool call clears when its result shows in the tree.
- **Connection status.** `connecting`, `live`, `reconnecting`, or `closed`, so a UI can
  say honestly whether what it shows is current.

On reconnect, streamed text starts over, because [deltas](./glossary.md#delta) are allowed to
have been dropped. The tree and the pending tool calls stay and resume from their cursors,
so a call that waits for the user is still there. The client's writes go
through the same routes as anyone's, carrying `expectedHeadNodeId`, and a 409 surfaces as
a typed `StaleHeadConflict` the UI can turn into "this conversation moved, refresh."

## The agent package

`@rharvey/whorl` saves a host the wiring that [`examples/chat`](../examples/chat) does by
hand in about 900 lines. `defineAgent` describes the agent in one place, and
`agentRunOptions(definition, provider)` returns its share of the arguments to
`createHttpHost`. The host spreads it in beside its own driver, identity resolver and
secret key. [`configuring-an-agent.md`](./configuring-an-agent.md) covers every field and
its defaults, and [`examples/web-host`](../examples/web-host) is a whole server built this
way, with a browser page.
