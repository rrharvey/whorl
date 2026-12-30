# Putting your agent on a server

<!-- covers: packages/whorl/src/http/** packages/whorl/src/browser/** packages/whorl/src/agent/index.ts packages/react/src/** examples/web-host/** -->

So far you have talked to your agent in `whorl-dev`, which is for you alone. To let other people use
it, you run it on a server of your own. Whorl gives you both halves: `createHttpHost` makes the
routes a browser calls, and a small browser library calls them.
[`examples/web-host`](../examples/web-host) is a complete server with a page to chat on. Start from
it if you can.

While you build it, [run the dev tools beside your server](./devtools-beside-your-app.md) to see what
each message made the agent do.

**Until you set `canAccess`, every user of a tenant can open every conversation in it.** A tenant is
one of your customers, or whatever group of people you keep apart from the rest. Read [Who can open
a conversation](./access-control.md) before you go live.

## What you bring

Whorl needs three things that only you can supply:

- **Who is calling.** A function that reads your login cookie or token and says who the user is.
- **Where conversations are saved.** A [database driver](./storage.md).
- **A [secret key](./secret-key.md),** from wherever you keep secrets.

You also have two jobs that `whorl-dev` did for you: carrying on after a crash, and deciding who may
open which conversation.

The server itself keeps nothing that matters in memory. You can restart it at any time, and a
browser that was connected picks up where it was.

## A minimal server

<!-- docs-check setup
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
import type { SecretHashKey } from '@rharvey/whorl/conversation'
declare const notesAgent: AgentDefinition
declare const provider: ModelProvider
declare function loadSecretHashKey(): Promise<SecretHashKey>
declare function verifySession(headers: Headers): Promise<{ tenant: string; user: string } | undefined>
-->

```ts
import { createServer } from 'node:http'
import { agentRunOptions } from '@rharvey/whorl'
import { createHttpHost, IdentityRejectedError, startedByCaller } from '@rharvey/whorl/http'
import { PostgresDriver } from '@rharvey/whorl-postgres'

const host = createHttpHost({
  ...agentRunOptions(notesAgent, provider),
  driver: await PostgresDriver.connect({
    connectionString: process.env.DATABASE_URL ?? 'postgres://localhost:5432/notes',
  }),
  secretHashKey: await loadSecretHashKey(),
  identity: async ({ headers }) => {
    const session = await verifySession(headers) // your own login check
    if (session === undefined) throw new IdentityRejectedError(401, 'sign in first')
    return { tenantId: session.tenant, principal: session.user }
  },
  canAccess: startedByCaller, // only the person who started a conversation may open it
})

createServer(host.requestListener).listen(8080)
```

`host.fetch` is the same server for Hono, Bun, Deno and anything else that works with `Request` and
`Response`. To add the routes to a server you already have, set `basePath: '/whorl'` and pass
requests under that path to the host.

## Who is calling

`identity` runs on every request and returns two ids:

- **`tenantId`** keeps customers apart. Everything is stored under it, so one tenant can never reach
  another's conversations, whatever id a request names.
- **`principal`** is the person. It is saved for good in the log, so use an id from your own
  database, and never a name or an email address. An email address gets a 500 error, to stop you
  shipping it.

`insecureLocalDevIdentity()` treats everyone as the same user. It is only for trying things out on
your own computer.

If you serve several agents, you can also
[choose a new conversation's agent](./serving-several-agents.md#choosing-by-who-is-calling) from
these ids.

### Handing tools your own values

A tool often needs more than ids, such as a database connection for the signed-in customer. Return
it as `hostContext` beside the other two. Every tool, hook and reply check then gets it as
`context.host`. It is never saved. Use the same type in `defineAgent<NotesHost>(...)` and
`tool<NotesHost>(...)`, and TypeScript checks that they agree.

## What a tool handler is told

One set of tools serves every user, so each call says whose it is. These are on the `context` a tool
gets:

| Field            | What it holds                                                              |
| ---------------- | -------------------------------------------------------------------------- |
| `scope`          | `tenantId` and `conversationId`. Use `tenantId` to pick whose data to read |
| `principal`      | The person whose request started the turn, or carried it on                |
| `host`           | Your `hostContext`                                                         |
| `runId`          | The [run](./glossary.md#run) this call belongs to                          |
| `toolCallId`     | This call's id                                                             |
| `idempotencyKey` | Stays the same if the call runs again after a crash                        |
| `stepIndex`      | Which step asked for the call, from 0                                      |
| `signal`         | Tells you the user cancelled or time ran out                               |
| `path`           | The conversation so far                                                    |

The tenant comes from your `identity` function, so nobody can name another tenant to a tool.

## After a crash

A server that dies in the middle of a turn leaves that turn open. `createHttpHost` doesn't close it,
so your code has to call `recoverRuns` for the conversation before a new turn runs there.
[Recovering after a crash](./crash-recovery.md#recovering-after-a-crash) shows how.

## Metrics, audit and tracing

Each of these reads the log as conversations happen. Pass the ones you want as `projections`:

<!-- docs-check setup
import { createHttpHost, type HttpHostOptions } from '@rharvey/whorl/http'
import { createAuditProjection, type AuditStore } from '@rharvey/whorl/audit'
import { createMetricsProjection, type MetricsStore } from '@rharvey/whorl/metrics'
declare const options: Omit<HttpHostOptions, 'projections' | 'idleWriterSweepMs'>
declare const metricsStore: MetricsStore
declare const auditStore: AuditStore
-->

```ts
const host = createHttpHost({
  ...options,
  projections: (log) => [
    createMetricsProjection({ ...log, store: metricsStore, onError: console.error }),
    createAuditProjection({ ...log, store: auditStore, onError: console.error }),
  ],
  idleWriterSweepMs: 10 * 60_000, // let go of a conversation after 10 quiet minutes
})
```

- **Always set `onError`.** A reader that fails never fails a user's request, so this is the only
  way you hear about it.
- **Set `idleWriterSweepMs`,** or the server keeps every conversation it has touched in memory until
  it stops.
- **[OpenTelemetry](./opentelemetry.md) goes in the same list.** [Diagnostics](./diagnostics.md)
  doesn't. You start it yourself.
- **List metrics and audit when you
  [erase conversations](./deleting-a-conversation.md#the-readers-to-wait-for),** so that nothing is
  erased before they have read it. `watchReaderLag` in `@rharvey/whorl/diagnostics` tells you when
  one falls behind.

## Which web pages can call it

By default, only pages from the same address as the server. To allow others, set `allowedOrigins`:

- **A list,** such as `['https://app.example.com']`, lets those pages in with their cookies.
- **`'*'`** lets any page in, without cookies. Use it only when callers send a token.

A request body may be up to 1 MB. Change it with `maxBodyBytes`. [`SECURITY.md`](../SECURITY.md)
lists other limits to know about.

## The browser side

In React, use [`useConversation`](./react.md). Anywhere else, `createConversationClient` from
`@rharvey/whorl/browser` gives you an object with `getState`, `subscribe` and a method for each
action. Pass it `baseUrl`, `conversationId` and `headers`, which can be a function so that a fresh
token is used each time.

Its state holds three things: the messages, the text and tool calls in progress, and whether it is
connected. It reconnects on its own. It stops when trying again can't help: when the user isn't
allowed (`accessDenied`), or when the page is too old for the server (`unsupportedProtocol`).

If someone else changed the conversation first, a write fails with `StaleHeadConflict`. Show the
user the new state and let them send again.

`listConversations` fetches the user's history, a page at a time.

A browser never receives system prompts, tool results or the model's reasoning. It sees a tool's
arguments only when a person must answer the call, or when the tool sets `showArguments`. Anything
your code sends with [`progress`](./react.md#show-what-your-agent-is-doing) goes to the browser as
written.

## The routes

| Route                              | What it does                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `GET /conversations`               | Lists the user's conversations ([history](./access-control.md#the-history-list)) |
| `POST /conversations/:id/messages` | Adds a message and starts a turn                                                 |
| `GET /conversations/:id/stream`    | Sends what happens as it happens                                                 |
| `POST /conversations/:id/branches` | Edits, regenerates or retries from any message                                   |
| `POST /conversations/:id/path`     | Switches branch                                                                  |
| `POST /conversations/:id/deletion` | [Deletes](./deleting-a-conversation.md) the conversation                         |
| `GET /conversations/:id/skills`    | Lists the [skills](./skills.md#letting-a-person-call-a-skill) a person may call  |
| `POST /conversations/:id/blobs`    | Uploads a [file](./images-and-files.md)                                          |
| `GET /conversations/:id/blobs`     | Downloads one                                                                    |
| `POST /runs/:id/tool-result`       | Answers a [tool that runs in the browser](./client-side-tools.md)                |
| `POST /runs/:id/tool-decision`     | [Approves or declines](./approving-tool-calls.md) a tool call                    |
| `POST /runs/:id/cancel`            | Stops a turn                                                                     |
| `GET /runs/:id`                    | Says whether a run has finished                                                  |

A route that starts a turn answers as soon as the message is saved, and the answer arrives on the
stream. [The client protocol](./client-protocol.md) has every detail, for a client in another
language.
