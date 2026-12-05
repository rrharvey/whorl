# Events reference

Every event whorl writes is an envelope plus a payload. The envelope carries the fields
that answer, years later, who did this, in which conversation, in what order. The payload
carries the fact itself. Events are never edited after they are written, so any field
that cannot be filled in later had to be in the envelope from day one. That one
constraint shaped most of this page.

Types are named `entity.lifecycle`, lowercase and dotted: `tool.call.started`,
`message.appended`, `run.completed`. The verb set is closed, so a reader can subscribe by
prefix (`tool.*`, `run.*`) and write one generic handler instead of guessing whether
`finished` and `done` mean different things.

Every event lives in one of two scopes. Run-scoped events carry a `runId` and take their
position numbers on that run's own stream. Conversation-scoped events have no `runId` and
take theirs on the conversation's stream. The split exists because some facts, like an
approval granted an hour after the run paused, have no run to belong to.

Consumers follow four rules: ignore types and fields you do not recognize, drop the
second copy of any event `id` you have already seen, tolerate a `causedBy` that points at
an event you never received, and refuse any record whose envelope version is above your
own.

This page is the reference for the envelope, the naming rule, and the consumer
contract. The list of types has its own page. Three companion pages carry the mechanics:
content and secrets, the context record, and crash recovery.

## The envelope

| Field                                                         | What it holds                                                                                                                      |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                                          | A unique event id, a ULID (an id that sorts by creation time and needs no coordination to mint)                                    |
| `type`                                                        | The type name. Consumers switch on it                                                                                              |
| `ev`                                                          | The envelope version: which rules read this record. Not the same as `v`                                                            |
| `v`                                                           | The schema version of this type's payload. Not the stream's version, not the envelope's                                            |
| `conversationId`                                              | Required on every event. Conversation-scoped events have no `runId` to derive it from, and nothing can add it afterwards           |
| `seq`                                                         | The event's position in its stream, assigned in order by the stream's single writer. Durable events only                           |
| `ts`                                                          | Wall-clock time, for humans reading logs. Never used for ordering                                                                  |
| `traceId`, `runId?`, `parentRunId?`, `stepId?`, `toolCallId?` | The correlation ids. A missing `runId` means the event belongs to the conversation scope                                           |
| `causedBy?`                                                   | The id of the event that triggered this one                                                                                        |
| `tenantId`                                                    | Which tenant (one customer's isolated space) owns this                                                                             |
| `durability`                                                  | `durable` or `transient`. A reader could derive it from `type`, but reading a field is cheaper than carrying the whole type list   |
| `initiator`                                                   | The kind of actor: `model`, `user`, or `system`                                                                                    |
| `principal`                                                   | Which actor: a stand-in id the host issued for a specific user, service account, or API key. Never a name, an email, or a username |
| `fulfilledBy?`                                                | The actor that resolved a suspended tool call, in the same shape as `principal`                                                    |

The envelope carries no redaction flag, no visibility hints, and no severity. Each
projection decides those for itself, and a flag stamped into a permanent record cannot
change when the policy does.

`initiator` exists for audit. A tool call the model asked for and a tool call the user
asked for run through the same code, and they are different facts. An answer a tool's
result wrote is appended with `initiator: system`, so it reads differently from a model's
answer, which carries `model`. `principal` then says
which actor it was, because `initiator: user` names a category. Any product with shared
conversations, human takeover, or approvals needs the difference: an `approval.granted`
that cannot name the approver is not an approval record. The framework never looks
inside the value, exactly as with `tenantId`. The host defines identity.

### Stand-in ids, never identities

`principal` is always a stand-in id: `usr_8f3k2`, never an email address. Events are
permanent, and someone will eventually ask for their data to be deleted. A real identity
inside a record nobody may edit makes those two facts collide. So the host owns the
mapping from stand-in id to person, stores it outside the event system, and deletes the
mapping when asked. Nobody edits events.

We rejected erasure by rewriting. Editing records, and destroying a per-event encryption
key to make a record unreadable, both break the records-never-change property everything
else here leans on, and neither buys anything the mapping delete does not.

Deleting the mapping severs the envelope's link to a person, and that is all it does.
Content inside payloads can still name someone outright, and timestamps plus conversation
structure can single someone out in combination. The mapping delete is one control.
Deleting the content ([`deleting-a-conversation.md`](./deleting-a-conversation.md)) and
tagging it ([`content-parts.md`](./content-parts.md)) carry the rest. Whether the
combination satisfies a given deletion request needs legal review, not an engineering
decision.

### The envelope's own version

`ev` says which rules read this record. It gets bumped only when the reading rules
change: a field's meaning shifts, a required field goes away, or scopes stop being told
apart by `runId`. Adding a field never bumps it, because consumers already ignore fields
they do not recognize.

The field earns its bytes for one reason: a reader that meets an `ev` above its own
refuses the record. A bump means old rules cannot safely read this record, and parsing on
anyway produces confident nonsense. This is the one exception to the must-ignore rule
below. The live risk it guards is scope itself, because scope is derived from whether
`runId` is present, and changing that inference would make every consumer misread all of
history with no error to show for it.

### The two scopes

Some events happen while no run is running. A user edits a message while the agent is
idle. An approver resolves an approval an hour after the run paused. A setting changes
between runs. These are permanent facts with no run to belong to, so the schema records
them on the conversation's own stream. We rejected wrapping them in a synthetic "session
run": it would mean fake lifecycle events, noise in every run listing, and no answer to
"when does it end."

- **Run scope.** `runId` is present, and `seq` counts on the run's own stream. The
  `run.*`, `step.*`, `model.*`, `tool.*`, `context.*`, and `guardrail.*` families live
  here.
- **Conversation scope.** `runId` is absent, and `seq` counts on the conversation's
  stream. `config.changed`, `approval.*`, `context.state.*`, `branch.created`,
  `path.moved`, and `message.appended` live here, several in both scopes.

Which scope a type may use is part of the spec, never the emitter's choice. Two run-family
types may also appear on the conversation stream: `tool.call.expired`, for a suspension
whose run is gone, and `run.status.changed`, the marker that tells a conversation reader
which run to follow. `conversation.deletion.marked` is conversation-only, because it is a
fact about the whole conversation and the streams it destroys include every run's.
`conversation.agent.bound` is conversation-only too, and it may stand only at seq 1, where
it names the agent the conversation belongs to.

`tool.call.expired` names the call that gave up in the envelope's `toolCallId`, the same
field every other tool call event uses. Logs written before that change leave it off. A reader of such a
log meets an expiry with only the run and the tool's name, and the metrics projection
writes no row for it.

Nothing promises a total order across streams, and nothing needs one. Conversation state
is built by replaying the tree operations, causality is `causedBy`, and `ts` serves
humans. Each stream is gapless within itself.

## Naming: `entity.lifecycle`

Prefix matching is how a reader subscribes, so types are dotted and lowercase. The verb
set is closed: `requested`, `started`, `completed`, `failed`, `cancelled`, `denied`,
`expired`, `appended`, `delta`, `evaluated`, `changed`, `marked`, `retried`, `abandoned`. A new type
reuses an existing verb or makes a case for a new one. We closed the set because
`finished`, `done`, `ended`, and `complete` otherwise creep in meaning slightly
different things, and no consumer can write generic handling against that.

`marked` exists because `requested` would have lied. Everywhere else, `requested`
promises a later event carrying the outcome: `tool.call.requested` and
`approval.requested` both keep that promise, and a consumer that pairs the two is right
to. A deletion mark has no such partner and never will, because the outcome destroys the
stream the outcome would be written on. `marked` says: this record put something into a
state it stays in, and nothing further is coming.

`retried` exists because `failed` would have lied the other way. `failed` promises the
thing is over, and a retried attempt is not over. The same request is about to go out
again, and its real outcome arrives later as `model.response.completed` or
`model.response.failed`.

`abandoned` exists because every other ending would claim something nobody knows. A
request whose process died has an outcome no one saw. `failed` would say the provider
answered with an error, `cancelled` that somebody stopped it, and `expired` that a
deadline ran out. `model.request.abandoned` says only that a later process gave up
waiting. The provider may still have billed the whole request.

## The type list

The full list of types, with notes on the ones that need them, is on
[`event-types.md`](./event-types.md).

## One payload rule

No event payload may contain a collection that grows with the length of the run. The
classic violation is a fat turn-start event carrying the whole message history: persisted,
that stores every message once per turn, so a 100-turn run with 2KB messages carries
about 10MB of events to represent 200KB of content, multiplied by every store that keeps
a copy. The rule also bounds cumulative cost: a small field restated on every step still
adds up to steps times field size across a session.

The rule is checkable against the type definitions, and two pages show the shapes that
satisfy it: [`context-record.md`](./context-record.md) for the fields too big to restate
on every step, and [`content-parts.md`](./content-parts.md) for content of any size.

## The consumer contract

The published version of this contract lives in
[`packages/events/README.md`](../packages/events/README.md), which is where a consumer
reads it. This section is where the reasoning lives. Change one and change the other.

- **Must-ignore, from day one.** Consumers ignore unknown event types and unknown fields.
  With that rule, adding a type or an optional field is non-breaking forever. Without it,
  every addition is a major version, and additions stop happening.
- **Consumers drop duplicates by `id`.** Delivery is at-least-once (an event may arrive
  twice, and a written event never arrives zero times), and eager echoes arrive ahead of
  the durable write. A reader that double-counts on a retry has a consumer bug, not a
  delivery bug.
- **Consumers tolerate a dangling `causedBy`.** Cause and effect cross streams, and the
  no-gaps guarantee holds only inside one stream. Concretely: a run crashes and loses its
  buffered tail, the client had already rendered an approval request from an eager echo,
  and the approver grants it an hour later. That `approval.granted` points at an event
  the log never recorded. Surface it, because it usually means a tail was lost, and never
  crash on it.
- **Versions are per type, never per stream.** A stream-wide schema version would force
  every consumer to re-certify when one tool payload changes. `v` says what shape this
  payload is. `ev` says what rules read the record. A breaking payload change gets a `v`
  bump with a window where both versions are emitted, at least for the client, since that
  is the public surface.
- **Persisted events are permanent.** An audit record written this year must be readable
  by code that knows only the current version. A type name is never reused with different
  semantics.

## Open issues

- Portable usage fields ([#45](https://github.com/rrharvey/whorl/issues/45))
