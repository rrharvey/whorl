# Finding and watching streams

A storage driver answers two kinds of question beyond reading and writing a stream. The
first is "what do you hold." `listStreams` returns a conversation's streams,
`listConversations` returns a person's conversations, and `listTenants` returns every
tenant. The second is "has anything changed." The optional `watch` method tells a reader
that a stream grew.

The listing methods exist because of a circle. Everything else in whorl is learned by
reading the log. Which streams exist cannot be learned that way, because a reader would
have to read the streams to find them. The driver already knows, so the driver answers.

Every list is ordered by a counter in the store that only goes up, never by a clock,
because clocks skew and run backwards after a restore. Lists that a reader walks page by
page take a cursor, a bookmark naming where the last page ended. A listing that could
silently skip a row refuses the request instead.

`watch` sends hints, never data. A driver that hears about an append calls back with how
far the stream now reaches, and the reader still fetches the records with `read`. A late,
repeated, or lost hint costs the reader some waiting and nothing else, because live
readers keep a slow poll as a backstop. That makes the method safe to leave out, and the
SQLite driver does.

The interface as a whole, and the SQLite and memory drivers, are on
[`storage.md`](./storage.md).

## Finding things

**`listStreams` returns a conversation's streams**: the conversation's own stream plus
one per run that has ever opened. It is the only way to find a conversation's runs, and
the reason is a circle. Everything else in the system is learned by reading the log, but
"which streams exist" cannot be, because a reader would need to read the streams to
discover them. Something outside the log has to break the circle, and the driver already
knows.

The split stays clean. The driver answers "what streams do you hold." The log answers
"what happened, and how do these runs relate," with sub-runs found by `parentRunId`. The
driver never becomes a second source of truth, because it never decodes a record. One
thing only `listStreams` can report: a stream that was opened and never written, which is
the run that crashed before its first append. No event announces those. (A
conversation-scoped `run.started` was considered for that job and rejected, because
`run.*` is run-scoped only, and a parallel event type for the same fact is vocabulary
duplication.)

**`listStreams` lists streams oldest first, and `after` asks only for the newer ones.** A
reader that keeps asking for new runs would otherwise read a list that grows with every
run the conversation ever had, and a long conversation gains a run stream every turn and
every compaction. The cursor is a stream, and the driver returns the streams created
after it. A cursor the driver does not hold live, because it never existed or was
destroyed, gets the whole list, since the reader cannot know what it missed. A driver
that ignored `after` would still return correct streams, and would make every reader
start everything again on every pass. Each driver indexes a conversation's streams by creation, so the cursor is a range
walk and not a read of every stream. The conformance kit checks the order and the cursor
for each driver.

Two streams opened at the same moment can commit in the other order, so a stream can
appear after a newer one has. A reader that moves its cursor to the newest stream it saw
would miss that one for good. So a projection keeps its cursor sixteen streams behind
the newest, lists those again each pass, and skips the ones it already started.

**`listConversations` finds a person's conversations.** It takes a tenant and an optional
principal (the stand-in id for a user, from
[`events-reference.md`](./events-reference.md)), and returns conversations most recently
active first. Opening a stream may name the principal doing it, and the driver records
that on the stream. Everywhere else the driver stores bytes and knows nothing about them.
Here it holds one fact with meaning. We put it in the driver because conversation history
is a primary read path, and the tidier home, a projection over the log, would mean
replaying every conversation on every cold start to draw a screen people open all day.

Three rules bound it. A conversation matches a principal when any of its streams was
opened by them, so a conversation handed from one person to another is findable by both.
The principal is kept from the first open of a stream and never overwritten, so resuming
a conversation does not rewrite who started it. And the log stays the truth: every event
carries `principal`, so this index can be rebuilt or replaced without touching a stored
event. Its limit follows from its source: someone who only read a conversation, or who
acted under a stream another person opened, will not match here. When that matters, the
answer is a projection over the log, and this stays the fast path.

**Two orderings exist because activity moves and an id does not.** `order: 'activity'`,
the default, is what a person's history list reads, and it cannot be paged safely. While
a walk is running, a conversation on a page already read can get touched, jump to the
front, and push an unread one back onto ground the walk has covered. That conversation is
never seen, and nothing warns, because a listing that skipped a row looks exactly like a
listing of a tenant that never had it. So `order: 'id'` sorts by conversation id and
takes an `after` cursor (a bookmark naming where the last page ended), and passing
`after` without `order: 'id'` is a `RangeError` instead of a page that silently drops
rows.

**Ordering comes from a counter, never a clock.** Each stream records a `created` tick
and an `updated` tick from a counter in the store that only goes up. Whorl does not use the
wall clock, for the reason `seq` exists: clocks skew and go backwards across a restore, and
time orders nothing in this design. A display that wants a real date reads it from the
log.

**`listTenants` returns every tenant the driver holds a stream for.** It is the entry
point for a cold start, because every other query takes a tenant as an argument. It takes
no limit, unlike `listConversations`, because skipping a tenant during a rebuild does not
give a smaller answer. It gives a wrong one.

## Watching a stream

`watch` is the one optional method, and a notification from it is a hint, never data. A
driver that can hear about appends, from this process or another, calls `onAppend` with
how far the stream now reaches. Records still come only from `read`. A hint that is late,
wrong, repeated, or lost costs a reader some waiting and nothing else, because live
readers keep a slow poll as a backstop. That is what makes the method safe to leave out,
safe to build on whatever change feed a backing store happens to have, and safe to
implement sloppily. Its consumer is the shared stream tail, `StreamHub` in
`packages/log`, which folds these hints into the same wake path the in-process writer
already pokes.
[`running-on-several-machines.md`](./running-on-several-machines.md) has the full picture.

This does not reopen the rejected opaque epoch token. That rejection was about moving a
core concept, what a stale writer means, inside one driver where the kit could not test
it. `watch` is the opposite shape: a skippable speed-up over a mechanism the framework
fully owns and fully tests. Correctness never depends on it. A driver without it is just
slower to deliver.

The conformance kit proves delivery, never the absence of misses. Its watch tests assert
a hint arrives after an append, hints reach the tail, streams stay isolated, watching a
stream that does not exist yet works, and nothing fires after abort. No test can prove a
driver never drops a notification, and none needs to, because a dropped one costs waiting
only.

The reference SQLite driver leaves `watch` out on purpose: `node:sqlite`'s change hooks
only fire for writes on the same connection, so a SQLite `watch` would repeat what the
in-process poke already said and reveal nothing about another process. The in-memory and
Postgres drivers implement it, so the conformance run shows both the skip and the pass.
The Postgres driver builds it on `LISTEN/NOTIFY`, and its hints cross processes.

## Open issues

- Cost of a cold-start walk ([#54](https://github.com/rrharvey/whorl/issues/54))
