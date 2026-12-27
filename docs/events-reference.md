# Events reference

<!-- covers: packages/whorl/src/events/** -->

Every [event](./glossary.md#event) Whorl writes is an envelope plus a payload. The envelope answers, years
later, who did this, in which conversation, and in what order. The payload carries the
fact itself. Events are never edited after they are written, so a field that cannot be
filled in later has to be in the envelope from the start.

Type names follow `entity.lifecycle`, lowercase and dotted: `tool.call.started`,
`message.appended`, `run.completed`. The verbs come from a closed list, so a reader can
subscribe by prefix, such as `tool.*`, and handle every type in a family the same way.

Every event belongs to one of two scopes. A run-scoped event carries a `runId` and is
numbered on that run's own stream. A [run](./glossary.md#run) is Whorl's work on one [turn](./glossary.md#turn). A
conversation-scoped event has no `runId` and is numbered on the [conversation](./glossary.md#conversation)'s stream.
Some facts, such as a user editing a message while the agent is idle, have no run to
belong to.

Readers follow four rules: ignore types and fields you do not recognize, drop the second
copy of any event `id` you have already seen, tolerate a `causedBy` that points at an
event you never received, and refuse any record whose envelope version is above your own.

This page covers the envelope, the names and the reader rules.
[`event-types.md`](./event-types.md) lists every type.
[`content-parts.md`](./content-parts.md) covers content, and
[`context-record.md`](./context-record.md) covers the record of each request.

## The envelope

The event type is [`WhorlEvent`](./reference/api/@rharvey/whorl/events.md#whorlevent)
in `@rharvey/whorl/events`. Its envelope fields:

| Field                                            | What it holds                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------- |
| `id`                                             | A unique id that sorts by creation time                              |
| `type`                                           | The type name. Readers switch on it                                  |
| `ev`                                             | The envelope version: which rules read this record                   |
| `v`                                              | The version of this type's payload shape                             |
| `tenantId`                                       | Which tenant owns the event. A tenant is one of the host's customers |
| `conversationId`                                 | Required on every event                                              |
| `runId`                                          | Present on run-scoped events only                                    |
| `seq`                                            | Position in its stream. Durable events only                          |
| `ts`                                             | Wall-clock time, for people. Never used for ordering                 |
| `traceId`, `parentRunId`, `stepId`, `toolCallId` | Ids that tie related events together                                 |
| `causedBy`                                       | The id of the event that triggered this one                          |
| `durability`                                     | `durable` or `transient`                                             |
| `initiator`                                      | The kind of actor: `model`, `user` or `system`                       |
| `principal`                                      | Which actor, as a stand-in id the host issued                        |
| `fulfilledBy`                                    | Who answered a paused tool call, in the same shape as `principal`    |

The envelope carries no redaction flag, visibility hint or severity. Each reader decides
those for itself, because a flag stamped into a permanent record cannot change when the
policy does.

`initiator` and `principal` exist for audit. A tool call the model asked for and one the
user asked for run the same code, and they are different facts. `initiator` names the
kind of actor, and `principal` names which one. Whorl never looks inside `principal`,
just as it never looks inside `tenantId`. The [host](./glossary.md#host) defines identity.

### Stand-in ids

`principal` is always a stand-in id, such as `usr_8f3k2`, never a name or an email.
Records store stand-in ids, and only the host holds the mapping to a person. When someone
asks to be forgotten, the host deletes its mapping, and no event is edited.

Deleting the mapping cuts the envelope's link to a person, and that is all. Message
content can still name someone, and timestamps plus the shape of a conversation can
single someone out. [`deleting-a-conversation.md`](./deleting-a-conversation.md) and
the `secret` tag in [`content-parts.md`](./content-parts.md) cover content. Whether the
combination meets a given deletion request needs legal review, not an engineering
decision. [Record 0037](./decisions/0037-records-hold-stand-in-ids.md) covers the
options that lost.

### The envelope version

`ev` changes only when the rules for reading a record change: a field's meaning shifts, a
required field goes away, or scopes stop being told apart by `runId`. Adding a field never
changes it, because readers ignore fields they do not know. A reader that meets an `ev`
above its own refuses the record, because reading it with old rules would give confident
nonsense.

### The two scopes

- **Run scope.** `runId` is present, and `seq` counts on the run's stream. The `run.*`,
  `step.*`, `model.*`, `tool.*`, `context.*` and `guardrail.*` families live here.
- **Conversation scope.** `runId` is absent, and `seq` counts on the conversation's
  stream. `branch.created`, `path.moved`, `context.state.*`, `message.appended` and the
  `conversation.*` events live here.

Which scope a type may use is fixed by the type, never chosen by the [writer](./glossary.md#writer).
`message.appended` and `context.state.*` appear in both. `tool.call.expired` and
`run.status.changed` also appear on the conversation stream: the first for a pause whose
run is gone, the second to tell a conversation reader which run to follow.
`conversation.agent.bound` may appear only at `seq` 1.

Nothing orders events across streams, and nothing needs to. `causedBy` links cause and
effect, and each [stream](./glossary.md#stream) has no gaps within itself.
[Record 0035](./decisions/0035-events-have-two-scopes.md) explains why there is no
stand-in "session run" for conversation events.

## Names

Types are dotted and lowercase, because readers subscribe by prefix. The verbs are a
closed list: `requested`, `authorized`, `denied`, `started`, `paused`, `completed`, `failed`,
`cancelled`, `expired`, `retried`, `abandoned`, `recovered`, `created`, `appended`, `moved`,
`bound`, `changed`, `marked`, `archived`, `unarchived`, `assembled`, `compacted`, `evaluated`
and `delta`. A new type reuses one, or makes the case for a new one.

Four verbs say something precise:

- `marked` means the record put something into a state it stays in, and no outcome event
  follows. A deletion mark is the example: the outcome destroys the stream it would be
  written on. `requested` always promises an outcome event later.
- `retried` means the attempt failed and the same request is going out again. Its outcome
  arrives later as `model.response.completed` or `model.response.failed`.
- `abandoned` means a later process gave up waiting for an answer nobody saw. The provider
  may still have billed the request.
- `recovered` means a later process took over a run whose process ended part-way. The
  events after it say whether the run was ended or carried on.

[Record 0036](./decisions/0036-event-names-use-a-closed-set-of-verbs.md) explains why the
list is closed.

## One payload rule

No payload may hold a collection that grows with the length of the run. A turn-start
event that carried the whole history would store every message once per turn: a 100-turn
run with 2 KB messages would write about 10 MB of events for 200 KB of content. The
[context record](./glossary.md#context-record) restates large fields only now and then
([`context-record.md`](./context-record.md#full-statements-and-pointers)), and large
content goes to the [blob](./glossary.md#blob) store ([`content-parts.md`](./content-parts.md)).

## Reader rules

[The events README](../packages/whorl/src/events/README.md) publishes these rules for
anyone writing a reader. Change both together.

- **Ignore what you do not know.** Unknown types and unknown fields are skipped. So adding
  a type or an optional field never breaks a reader.
- **Drop duplicates by `id`.** Whorl may deliver an event twice, and never skips one that
  was written. A reader that counts a retry twice has a bug.
- **Tolerate a dangling `causedBy`.** Cause and effect can cross streams, and the no-gaps
  promise holds only inside one stream. A crash can lose a run's last buffered events
  while an event on another stream already points at one. Show it, because it usually
  means a lost tail, and never crash on it.
- **Versions are per type.** `v` says which shape a payload is. A breaking payload change
  bumps `v`, and the client sees both versions for a while.
- **Events are permanent.** A record written this year must be readable by code that
  knows only the current version. A type name is never reused with a new meaning.
  `decodeEvent` does this: it hands back an older payload in the current shape and leaves
  the stored bytes alone.
