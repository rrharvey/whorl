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

This page is the reference for the envelope and the type list. Three companion pages
carry the mechanics: content and secrets, the context record, and crash recovery.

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
asked for run through the same code, and they are different facts. `principal` then says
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

| Entity        | Events                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run           | `run.started`, `run.completed`, `run.failed`, `run.cancelled`, `run.paused`, `run.resumed`, `run.status.changed`                                       |
| Step          | `step.started`, `step.completed`, `step.failed`                                                                                                        |
| Context       | `context.assembled`, `context.compacted`                                                                                                               |
| Context state | `context.state.appended`, `context.state.denied`                                                                                                       |
| Model         | `model.request.started`, `model.request.retried`, `model.request.abandoned`, `model.response.completed`, `model.response.failed`                       |
| Message       | `message.appended`                                                                                                                                     |
| Tree          | `branch.created`, `path.moved`                                                                                                                         |
| Deletion      | `conversation.deletion.marked`                                                                                                                         |
| Tool          | `tool.call.requested`, `tool.call.authorized`, `tool.call.denied`, `tool.call.started`, `tool.call.completed`, `tool.call.failed`, `tool.call.expired` |
| Guardrail     | `guardrail.evaluated`                                                                                                                                  |
| Config        | `config.changed`                                                                                                                                       |
| Score         | `score.evaluated` — currently stored as a row, see below                                                                                               |
| Approval      | `approval.requested`, `approval.granted`, `approval.denied`, `approval.expired`                                                                        |
| _Transient_   | `model.output.delta`, `model.reasoning.delta`, `tool.arguments.delta` — each carries `anchorId` and `deltaIndex`, and no `seq`                         |

Notes on the types that need them:

- **`run.started` carries `runKind` and, on an eval run, a block saying what the run
  re-ran.** The kinds are `conversation`, `eval` and `call`. A `call` run is one model
  call a host made outside any turn. It has no parent, no `context.assembled` and no
  messages, so a reader that lists or scores turns can tell it apart by its kind. A replayed run holds `sourceRunId` and `sourceConversationId`. A case-sourced
  run holds `sourceCaseRef`. Both may add experiment fields. Two shapes instead of one
  all-optional shape, so a record cannot say "this is an eval" without saying of what.
- **A sub-agent is `run.started` with `parentRunId` set.** Sub-agents get no types of
  their own, because a parallel vocabulary would need maintaining in lockstep forever.
  Each sub-agent run has its own stream and its own `seq` space, and readers find
  children by index on `parentRunId`. A tool's own model calls take the same shape: the
  sub-run its meter opens also names the calling `toolCallId` on its `run.started`
  envelope.
- **There is no generic `error` event.** Errors are a payload shape on the `*.failed`
  types, which keeps each failure attached to the thing that failed. A standalone error
  type becomes the dumping ground for everything nobody modeled.
- **`message.appended` places the message and moves the head.** It carries
  `parentNodeId`, so it positions the message in the tree instead of implying a flat
  list. A send at the current head writes this one event, with no `path.moved` chaser
  saying the obvious. An assistant message may also carry provider-bound parts: where a
  provider requires a signed reasoning block to continue a turn, the block is stored
  verbatim on the node, tagged `internal`.
- **`path.moved` covers moves that append nothing**: a rewind, or a switch between two
  branches that both already have messages. Its payload is `{fromNodeId?, toNodeId}`.
  `fromNodeId` could be derived by replaying the stream, and it is carried anyway so
  audit reads "moved from X to Y" off a single record.
- **`branch.created` carries a `reason`**: `edit`, `regenerate`, `retry`, or `fork`. The
  four moves are the same write, so the reason is the only thing that tells them apart
  afterwards. The vocabulary may grow, so a reader that meets a reason it does not know
  keeps the fork point.
- **`context.assembled` fires once per step** and records everything that decided what
  the model saw. It is the largest payload in the system and has its own page:
  [`context-record.md`](./context-record.md).
- **`context.compacted` carries ranged substitutions**, an ordered list of
  non-overlapping `{fromNodeId, toNodeId, summaryNodeId}` entries, because real sessions
  get summarized repeatedly and partially, and a single node id could only describe one
  summary standing in for one prefix. It also names the `runId` of the sub-run that wrote
  the summaries, because summarization is a model call and its spend gets metered like
  any other run's.
- **`model.request.started` is written before the request goes out.** It carries the
  provider, the model, and `renderedBytes`, the size of the payload sent. The loop's own
  requests stop there, because `context.assembled` rebuilds their bytes. A tool's model
  call or a `call` run carries one more field, `request`, the body the caller built,
  tagged `internal`. It has no conversation to rebuild from, so the body is the record.
  A body over the host's cutoff is a `ref` to a blob in the conversation's store, written
  before the event. Such a call may also carry `purpose`, a short name like `summarize`
  that says what the call was for.
  [`metrics.md`](./metrics.md#a-tools-own-spend) covers how the call is metered.
- **`model.request.retried` records one attempt that hit a service-level error and was
  tried again.** A rate limit, an overload, a server error, a dropped connection. The
  payload carries the attempt number, the failure's `code` and `message`, the HTTP
  `status` where the provider gave one, `retryAfterMs` where the provider named a wait,
  and `delayMs`, the wait the adapter actually took. Those waits sit inside the gap
  between `model.request.started` and the response event, so this is the record that
  explains a slow response. The response events carry an optional `retries` count, so a
  reader scanning for slow calls sees it without pairing up the retried rows. A request
  that exhausts its retries still ends in `model.response.failed`.
- **`model.request.abandoned` is written by recovery, never by the loop.** A host that
  starts finds requests still open in runs that never ended and closes each one, with
  `causedBy` naming the request and `initiator: system`. `step.failed` and `run.failed`
  follow with the same code. [`metrics.md`](./metrics.md#three-corrections-the-build-made)
  covers how it is metered.
- **`model.response.completed` carries usage and stream timing.** `usage.normalized`
  holds the portable subset: `inputTokens`, `outputTokens`, `cacheReadTokens?`,
  `cacheWriteTokens?`. `usage.provider` holds the provider's raw usage object verbatim,
  because providers disagree about what they report. `firstTokenAt` and `lastTokenAt`
  sit beside them, measured by the model adapter, because the streaming channel that
  first witnessed those times is allowed to drop. A loop step's output is not here,
  because it rides `message.appended`. A tool's model call or a `call` run appends no
  message, so it carries `response`, the provider's answer as JSON text, tagged
  `internal`. A response over the cutoff is a `ref` to a blob. One whose blob could not
  be written is inline, because the call was already paid for.
- **`model.response.failed` and `run.cancelled` carry the partial output** the user
  already saw, the count of streamed deltas, and whatever partial usage the provider
  reported. A number the provider never sent stays absent, and the metrics projection
  labels any estimate as an estimate. The event never fakes a fact.
  [`surviving-a-crash.md`](./surviving-a-crash.md) covers what happens to the partial
  text.
- **`tool.call.started` is the intent record, written before the tool runs.** For an
  effectful tool the loop flushes it to disk and waits, so an effect can never happen
  without a durable record that it was attempted. Every `tool.call.started` carries an
  `idempotencyKey`, generated by the framework and passed to the tool. Tools declare
  `honorsIdempotencyKey` beside `effectful`, and resume branches on it: an honored key
  means retrying is safe because the external system drops the duplicate, so a crash
  between intent and outcome reconciles to exactly-once. An unhonored key means resume
  must not blindly retry, so the outcome is recorded as unknown and surfaced to a
  status-check hook or a human. That is the limit: effectful tools that ignore the key
  get at-least-once with unknown-outcome detection, never exactly-once.
- **`tool.call.completed` and `tool.call.failed` may carry `spend`**: one
  `{meter, quantity}` per name the handler reported through its meter, such as paid
  search queries. Quantities, never prices.
- **`tool.call.completed` may carry `detail`**, the JSON text a handler returned as
  `ToolResult.detail`, tagged `internal`. It says how the tool reached its answer, such
  as the candidates it weighed. `result` is what the model read, and the `tool` node is
  built from it alone, so detail never reaches a request or a client. A detail over the
  cutoff is a `ref` to a blob, and one whose blob could not be written is inline. A
  result a client sent back or an eval fixture replayed carries none.
- **`tool.call.requested` carries the candidate set** where the model constructed one, so
  a client-fulfilled result can be checked against what was actually offered.
- **A tool outcome's payload may carry a `fixture` block**,
  `{sourceRunId, sourceToolCallId, matchTier}`, recording where a replayed run's result
  came from, so any consumer can render a replayed run with no eval-specific knowledge.
  This block lives on the payload's own `fulfilledBy` field, which is distinct from the
  envelope field of the same name. `tool.call.failed` takes the same optional block, so a
  timeout read back from a recording reads differently from a timeout that happened live.
  A `system` fulfilment with no fixture block is the eval harness answering for itself: a
  declared stand-in result, or a failure saying nothing recorded matched.
- **`guardrail.evaluated` records allow and deny both.** A security review asks for proof
  the check ran, and an event that only fires on deny cannot provide it.
- **`config.changed` records configuration changes mid-conversation.** A run behaving
  differently because a setting flipped is exactly what audit exists to catch.
- **`approval.*` and `tool.call.authorized` are sequential.** The approval events record
  the human or policy decision. `tool.call.authorized` records the framework acting on
  that decision, linked by `causedBy`.
- **`context.state.denied` records rejected slot operations**: permission failures, stale
  removals, and members outside the offered candidate set. A stale client is a bug worth
  surfacing, never a silent no-op.
- **`conversation.deletion.marked` starts deletion and freezes the conversation.** It
  carries a `reason` (`user-request`, `retention`, or `admin`). Who asked rides the
  envelope's `principal`. It carries no range, because deletion takes the whole
  conversation. Destruction itself writes no event, because it removes the stream that
  would have to hold one.
  [`deleting-a-conversation.md`](./deleting-a-conversation.md) has the lifecycle. A write
  refused by the freeze is answered with a rejection the caller reads, never recorded as
  an event, because writing onto a conversation to record that it is closed to writes
  contradicts itself.
- **`score.evaluated` is currently a row, not an event.** The eval package stores each
  score in its own table, with exactly this payload shape
  ([`packages/eval/src/record.ts`](../packages/eval/src/record.ts)). The reason: a stream
  is named by a conversation or by a run, and a score belongs to neither, because it is
  written after the fact, possibly again later under a new scorer version, by somebody
  who must not reopen a finished run's stream. If a score ever becomes an event, its
  shape is already settled.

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
