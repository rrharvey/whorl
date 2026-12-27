# Deciding who can see a conversation

<!-- covers: packages/whorl/src/http/access.ts packages/whorl/src/http/identity.ts packages/whorl/src/http/host.ts packages/whorl/src/conversation/summaries.ts -->

Read this page before you let real users in. Whorl keeps your customers apart by itself. It doesn't
keep the people inside one customer apart until you tell it how.

> **The default is open inside a tenant.** Without a `canAccess` option, any signed-in user who has
> a conversation's id can read it, write to it and delete it, as long as they share its tenant.

A [tenant](./glossary.md#tenant) is the wall between customers, and you choose what it is. If every
user has one of their own, you are done. If several people share one, such as everyone at a company,
you pass a function that decides who may open what.

## How the check works

Your `identity` function returns a `tenantId` for each request, and nothing ever crosses from one
tenant to another.

Inside a tenant, `canAccess` decides. You pass it to `createHttpHost`, Whorl calls it for each
request, and it refuses unless your function returns `true`. `startedByCaller`, which comes with
Whorl, lets only the person who started a conversation open it. For anything else, such as sharing
with a team, you write the function.

Don't rely on hiding things in the page. A user can call the server's routes without it, so the
check has to be on the server.

## Choose your setup

| Who may see a conversation    | Tenant                     | `canAccess`       |
| ----------------------------- | -------------------------- | ----------------- |
| Only the user it belongs to   | One per user               | Not needed        |
| Only the user it belongs to   | One per customer           | `startedByCaller` |
| Some of a team, by your rules | One per customer           | Your own function |
| Everyone in a small group     | One per group or household | Not needed        |

This function lets the person who started a conversation do anything, and lets the people they
shared it with read it:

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

Look sharing up by tenant and conversation id together. Two tenants can use the same conversation
id.

## What the check is told

| Field            | What it holds                                                           |
| ---------------- | ----------------------------------------------------------------------- |
| `action`         | `read`, `write` or `delete`                                             |
| `tenantId`       | The tenant from your `identity` function                                |
| `principal`      | Who is asking, from the same place                                      |
| `conversationId` | The conversation. This comes from the caller, which is why you check it |
| `isNew`          | `true` when nobody has written to it yet                                |
| `startedBy`      | Who started it                                                          |
| `hostContext`    | Your own value from `identity`, such as the user's role                 |

- **Allow `isNew`,** or nobody can start a conversation. `startedByCaller` does.
- **`write` includes approving a tool call.** If only some people may approve, check that inside the
  tool.
- **Only `true` lets someone in.** Forgetting to return anything refuses them. If your function
  throws, they get a 500 error and nothing happens.

A refused person gets a 403 error and learns nothing about the conversation.

## The history list

`GET /conversations` returns the user's past conversations, newest first. By default those are the
ones they have written in. Whorl then asks `canAccess` about each and leaves out any the user can't
read.

To include conversations others started, set `conversationList: 'tenant'`.

> **Set `canAccess` too.** Without it, everyone sees the start of everyone else's conversations.

If you build your own list with `listConversationSummaries`, it checks nothing. Pass the user's
`principal`, or do your own check in `keep`.

## When you take access away

The next request is refused at once. A page that is already open stops getting updates within a
minute, because Whorl asks again every minute. What the person already received stays on their
screen.

Whorl doesn't check their login again for a page that is already open. To cut off an expired
session, return its id in `hostContext` and have `canAccess` check that it is still good.

## What is left to you

- **Proving who the caller is.** Everything here trusts your `identity` function.
- **Your tools.** A tool runs with your server's rights. Check that `context.principal` may do what
  the model asked for.
- **Anything that opens the database directly,** such as your own scripts and
  [the dev tools](./devtools.md). They skip these checks. Never put the dev tools on the internet.
- **Conversation ids.** Use long random ones, such as `crypto.randomUUID()`.

## Before you go live

1. Replace `insecureLocalDevIdentity()` with a real login check.
2. Decide what a tenant is. If two people who shouldn't read each other's conversations can share
   one, set `canAccess`.
3. If you set `conversationList: 'tenant'`, set `canAccess`.
4. Sign in as two users of one tenant, and try to open the first one's conversation as the second.
   You should get a 403.
5. Read the known limits in [`SECURITY.md`](../SECURITY.md).

The reasons are in [record 0071](./decisions/0071-the-host-decides-who-may-use-a-conversation.md).
