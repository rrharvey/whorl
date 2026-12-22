# Deciding who can see a conversation

<!-- covers: packages/whorl/src/http/access.ts packages/whorl/src/http/identity.ts packages/whorl/src/http/host.ts packages/whorl/src/conversation/summaries.ts -->

Read this page before you serve real users. Whorl keeps [tenants](./glossary.md#tenant) apart by itself. It does
not keep the users inside one tenant apart until you tell it how.

> **The default is open inside a tenant.** With no `canAccess` option, any signed-in user
> who has a [conversation's](./glossary.md#conversation) id can read it, write to it and delete it, as long as they
> share its tenant.

A tenant is the wall you choose. If each of your users has their own tenant, the default is
safe, and you can stop here. If several users share a tenant, such as everyone at one
company, pass `canAccess` to `createHttpHost`. The [host](./glossary.md#host) then asks your function about every
request for a conversation, and refuses the request unless the answer is `true`.
`startedByCaller` is a ready-made check that keeps each conversation to the person who
started it. For anything else, such as sharing inside a team, you write the function,
because only your app knows its own rules.

The host also serves a history list. By default it shows each user only the conversations
they have sent a message in. You can open it to the whole tenant, and `canAccess` then
decides which rows each person sees.

Your check has to run on the server. A page that hides a conversation has protected
nothing, because its user can call the routes directly. This page shows the setup for each
kind of app, what each action covers, how the list and open streams behave, and what Whorl
leaves to you.

## Choose your setup

Start from who should see a conversation.

| Who may see a conversation    | Tenant                     | `canAccess`       |
| ----------------------------- | -------------------------- | ----------------- |
| Only the user it belongs to   | One per user               | Not needed        |
| Only the user it belongs to   | One per customer           | `startedByCaller` |
| Some of a team, by your rules | One per customer           | Your own function |
| Everyone in a small group     | One per group or household | Not needed        |

**Keep each conversation to the person who started it.** Anyone in the tenant may start a
conversation, and only they can open it afterwards.

<!-- docs-check setup
import { createHttpHost, startedByCaller, type ConversationAccessCheck, type HttpHostOptions, type IdentityResolver } from '@rharvey/whorl/http'
declare const options: Omit<HttpHostOptions, 'identity' | 'canAccess'>
declare const identity: IdentityResolver
-->

```ts
const host = createHttpHost({ ...options, identity, canAccess: startedByCaller })
```

**Share by your own rules.** This check lets the person who started a conversation do
anything with it, lets the people they shared it with read it, and lets nobody else in.

<!-- docs-check setup
import { startedByCaller, type ConversationAccessCheck } from '@rharvey/whorl/http'
declare const shares: { has(tenantId: string, conversationId: string, user: string): Promise<boolean> }
-->

```ts
const canAccess: ConversationAccessCheck = async (request) => {
  if (startedByCaller(request)) return true
  if (request.action !== 'read') return false
  return await shares.has(request.tenantId, request.conversationId, request.principal)
}
```

Keep the sharing records in your own database, keyed by the tenant and the conversation id
together. Two tenants can use the same conversation id, so the id alone is not enough.

## What the check is told

| Field            | What it holds                                                                  |
| ---------------- | ------------------------------------------------------------------------------ |
| `action`         | `read`, `write` or `delete`                                                    |
| `tenantId`       | The tenant your identity [resolver](./glossary.md#resolver) returned           |
| `principal`      | The [principal](./glossary.md#principal) your resolver returned: who is asking |
| `conversationId` | The conversation the request is for                                            |
| `isNew`          | Whether nobody has written to the conversation yet                             |
| `startedBy`      | The principal who started it, read from the [log](./glossary.md#log)           |
| `hostContext`    | The value your resolver returned as `hostContext`, if any                      |

The tenant, the principal and `startedBy` never come from the request body, so a caller
cannot forge them. The conversation id does come from the caller, which is why you check it.

Handle `isNew`. The browser client makes up the id of a new conversation and opens its
stream before the first message, so a check that refuses a new conversation keeps that
person from starting one.

Return `hostContext` from the resolver when the check needs the user's role or team. The
host asks about each row of the history list, and a value already in hand saves one database
query per row.

## What each action covers

| Action   | Requests                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------- |
| `read`   | The event stream, a [run's](./glossary.md#run) state, a stored file, a row of the history list |
| `write`  | A message, an upload, a branch, a branch switch, a tool result, a tool approval, a cancel      |
| `delete` | Marking the conversation deleted, which cannot be undone                                       |

A person with `write` can answer a tool call that waits for approval. If only some people
may approve, check that inside the tool, or keep `write` to those people.

A refused request gets `403 {"error":"access-denied"}`, writes nothing, and tells the caller
nothing about the conversation. The check fails closed. Any answer other than `true` is a refusal, including `undefined`
from a function that forgot to return. A check that throws answers 500, and the request goes
no further.

## The history list

`GET /conversations` answers with a page of conversations, most recently active first. Each
row has the conversation's id, the start of its first message, its dates, and its agent. The
[browser client](./hosting.md#the-browser-client) calls it through `listConversations`.

The `conversationList` option decides whose conversations it starts from:

- **`own`**, the default, lists the conversations the caller has sent a message in.
- **`tenant`** lists every conversation in the tenant. Use it when people share
  conversations they have not written in yet.

Then the host asks `canAccess` whether the caller may `read` each one, and drops the rest.
So a row never appears that the caller could not open.

> **`conversationList: 'tenant'` with no `canAccess` shows every user's conversations to
> every other user**, with the start of each one's first message. Set both, unless the
> whole tenant shares everything.

A server that lists conversations with its own route calls `listConversationSummaries` from
`@rharvey/whorl/conversation`. That function trusts its caller. It checks no access, so pass
the signed-in user's `principal`, or run your own check in its `keep` function.

## Streams that are already open

A stream stays open long after its request was checked, so the host asks again:

- **Every minute.** When you take someone's access away, their open stream ends within a
  minute. The next request they make is refused at once.
- **When a new conversation starts.** Someone who opened a stream on an unused id, and
  waited for somebody else to start that conversation, is asked about before the first
  event goes out.

The host asks these questions with the identity from when the stream connected. It does not
run your identity resolver again, so an expired session keeps its open streams until they
disconnect. To end them sooner, return the session's id in `hostContext` and have `canAccess`
check that the session is still valid.

Messages a person already received stay on their device. Taking access away stops what comes
next.

## What Whorl leaves to you

- **Proving who the caller is.** Your identity resolver does that, and every check here
  rests on its answer. `insecureLocalDevIdentity()` checks nothing and is only for a laptop.
- **Your tools.** A tool reads and writes your data with your server's rights. Check inside
  the tool that the `principal` in its context may do what the model asked for.
- **Code that opens the database.** `canAccess` guards the HTTP routes. Your own scripts, the
  storage driver and the dev tools reach every conversation. Never expose
  [the dev tools](./devtools.md) to the network, because they have no sign-in.
- **Conversation ids.** Use long random ids, such as `crypto.randomUUID()`. They are not
  a password, and no check should rely on one being secret. A guessable id still lets a
  caller with no access learn that a conversation exists.

## Before you go live

1. Replace `insecureLocalDevIdentity()` with a resolver that verifies a session or a token.
2. Decide what a tenant is. If two people who should not read each other's conversations
   can share one, set `canAccess`.
3. If you set `conversationList: 'tenant'`, set `canAccess` too.
4. Sign in as two users of one tenant, and try to open the first one's conversation as the
   second. Expect a 403.
5. Read the known limits in [`SECURITY.md`](../SECURITY.md).

[Record 0072](./decisions/0072-the-host-decides-who-may-use-a-conversation.md) has the
reasons behind the default and the shape of the check.
