# Finding and watching streams

<!-- covers: packages/log/src/driver.ts packages/log/src/hub.ts -->

A storage driver answers two kinds of question beyond reading and writing a [stream](./glossary.md#stream). A
stream is one ordered list of [events](./glossary.md#event). Each [conversation](./glossary.md#conversation) has one, and each [run](./glossary.md#run) inside it
has its own. A run is everything the agent does to answer one message.

The first question is "what do you hold". `listStreams` returns a conversation's
streams, `listConversations` returns a person's conversations, and `listTenants` returns
every [tenant](./glossary.md#tenant). Whorl learns everything else by reading the [log](./glossary.md#log). It cannot learn which
streams exist that way, because it needs to know a stream before it can read it. The
driver already knows, so the driver answers.

The second question is "has anything changed". The optional `watch` method tells a
reader that a stream grew. It sends a hint, never data. The reader still fetches the
records with `read`. A late, repeated or lost hint costs the reader some waiting and
nothing else, because live readers also poll slowly as a backstop. So a driver may leave
`watch` out, and the SQLite driver does.

Every list is ordered by a counter in the store that only goes up, never by a clock.
Clocks drift between machines and jump backwards after a restore. A list that a reader
walks page by page takes a cursor, a bookmark naming where the last page ended. A
listing that could silently skip a row refuses the request instead.

The rest of the interface, and the SQLite and memory drivers, are on
[`storage.md`](./storage.md).

## Finding a conversation's runs: `listStreams`

`listStreams` returns the conversation's own stream and one stream for every run that
ever opened, oldest first. It is the only way to find a conversation's runs. It also
reports a run that opened its stream and crashed before writing anything, which no event
can announce.

The driver only answers which streams exist. How runs relate, such as which run started
a [sub-run](./glossary.md#sub-run), comes from the log, through each run's `parentRunId`. The driver never
decodes a record, so it never becomes a second source of truth.

Pass `after` with a stream to get only the streams created after it. A long conversation
gains a run stream every [turn](./glossary.md#turn), and a reader that checks for new runs would otherwise
read the whole list each time. A driver given a cursor it does not hold, because the
stream never existed or was destroyed, returns the whole list. The conformance kit
checks the order and the cursor on every driver.

Two streams opened at the same moment can commit in the other order, so a stream can
appear after a newer one. A [projection](./glossary.md#projection), a view built by reading the log, keeps the 17
newest streams it has seen. It passes the oldest of them as `after`, lists the rest
again on each pass, and skips the ones it already started.

## Finding a person's conversations: `listConversations`

`listConversations` takes a tenant and an optional [principal](./glossary.md#principal), and returns that
principal's conversations. A principal is the stand-in id for a user that the [host](./glossary.md#host)
issues. Records store stand-in ids, never names or emails, and only the host holds the
mapping to a person. [`events-reference.md`](./events-reference.md) has more on ids.

When a caller opens a stream, it may name the principal doing it, and the driver stores
that on the stream. This is the one fact with meaning that a driver holds. It lives in
the driver because a person's conversation list is read all day, and building it from
the log would mean replaying every conversation on every cold start.

- A conversation matches a principal when any of its streams was opened by them. A
  conversation handed from one person to another is found by both.
- The driver keeps the principal from the first open of a stream and never overwrites
  it. Resuming a conversation does not change who started it.
- Every event also carries its principal, so the log stays the truth. A host can rebuild
  this index, or replace it with a projection, without touching a stored event.
- A person who only read a conversation, or who acted on a stream someone else opened,
  does not match. A host that needs that answer builds a projection over the log.

### Two orders

- `order: 'activity'`, the default, lists the most recently active conversations first.
  Use it for a person's history list. It cannot be paged safely: while a walk runs, a
  conversation can jump to the front and push an unread one back onto a page already
  read.
- `order: 'id'` sorts by conversation id and takes an `after` cursor. Use it to walk a
  whole tenant. An id never changes, so no conversation is skipped.

Passing `after` without `order: 'id'` throws a `RangeError`. A page that silently drops
rows looks exactly like a tenant that never had them.

The default `limit` is 100.

## Starting from nothing: `listTenants`

`listTenants` returns every tenant the driver holds a stream for. A cold start begins
here, because every other query takes a tenant. It takes no limit. Skipping a tenant
during a rebuild gives a wrong answer, never a smaller one.

## Watching a stream: `watch`

A driver that can hear about appends, from this process or another, calls `onAppend`
with the stream's new tail. The consumer is `StreamHub` in `@rrharvey/whorl-log`, the
shared reader that wakes live readers when a stream grows.
[`running-on-several-machines.md`](./running-on-several-machines.md) explains how it
fits together across processes.

- Correctness never depends on `watch`. A driver without it delivers more slowly.
- A driver can build it on whatever change feed its store has, because a wrong hint
  does no harm.
- The conformance kit checks that a hint arrives after an append, that hints reach the
  tail, that streams stay separate, that watching a stream before it exists works, and
  that nothing fires after the caller aborts. It cannot prove a driver never misses a
  hint, and it does not need to.

Support in the built drivers:

| Driver   | `watch`                                                           |
| -------- | ----------------------------------------------------------------- |
| SQLite   | Left out. `node:sqlite` only reports writes on its own connection |
| Memory   | Built                                                             |
| Postgres | Built on `LISTEN/NOTIFY`, so hints cross processes                |

[Record 0021](./decisions/0021-a-wake-is-a-hint-never-data.md) explains why a wake is
only a hint.

## Open issues

- Cost of a cold-start walk ([#54](https://github.com/rrharvey/whorl/issues/54))
