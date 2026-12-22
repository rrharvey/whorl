# 0071. The host decides who may use a conversation, through one check

**Status:** accepted. Recorded on 2026-12-22, for
[#38](https://github.com/rrharvey/whorl/issues/38), when the history list was added.

## Context

The identity resolver names a tenant, and any user of that tenant could use any
conversation in it by id. A host could check the id in the URL inside its resolver, but the
run routes carry the id in the body, which a resolver never sees. The history list made
this matter more, because a user no longer has to know an id to find a conversation.

## Decision

- `createHttpHost` takes an optional `canAccess` check. The host asks it on every route
  that touches a conversation, with `read`, `write` or `delete`. Only `true` passes.
- Each route declares where its check happens, so a new route cannot leave it out.
- Left out, a tenant's users share everything, as before. The docs open with that.
- `startedByCaller` is exported, so the common private setup is one line.
- The list shows the caller's own conversations unless the host sets
  `conversationList: 'tenant'`, and asks `canAccess` about every row.
- An open stream is asked about again each minute, and when a new conversation starts.
- Whorl has no roles or sharing records of its own, because those differ by app.

## Consequences

- With a check set, each request reads the conversation's first event, to learn who
  started it.
- A refusal is a 403, so a caller learns that an id is in use. A new conversation and an
  unknown one look the same to Whorl, so a 404 would hide nothing.
- The list's cursor is the store's write counter, so it hints at how busy the store is. It
  never names a conversation the caller was refused.

## Options rejected

- **Private by default.** The safest default, but it would break every host whose tenant
  is a group that shares its conversations.
- **More input to the identity resolver.** It could not check a list or an open stream.
- **A role system inside Whorl.** It would fit some apps and get in the way of the rest.
