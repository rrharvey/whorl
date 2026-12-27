# Event types

<!-- covers: packages/whorl/src/events/** packages/whorl/src/run/events.ts packages/whorl/src/conversation/events.ts -->

Whorl writes a fixed set of [event](./glossary.md#event) types, grouped here by the thing each one describes:
runs, steps, context, model calls, messages, the [conversation](./glossary.md#conversation) tree, the conversation
itself, tools, and [guardrails](./glossary.md#guardrail). A few transient types carry streamed text as it arrives
and are never stored. The table below lists every type. It is built from `EVENT_TYPES`
in the events package, so it always matches the code. The notes under it explain the
ones whose shape needed a decision.

The notes keep coming back to one idea. An event is written once and never edited, so it
has to say everything a reader will need years later. A failure is a payload on the
`*.failed` type of the thing that failed, because a general error event becomes a dumping
ground. A sub-agent is an ordinary run with a parent, because a second set of types would
have to be kept in step forever.

Some events are written before the work they describe. `model.request.started` goes out
before the request does. `tool.call.started` is [flushed](./glossary.md#flush) to disk before an [effectful tool](./glossary.md#effectful-tool)
runs, so an effect can never happen without a record that it was attempted.

Two kinds of record look like events and are not. A score is stored as a row, because it
belongs to no run or conversation stream. A write refused because a conversation is being
deleted gets a rejection the caller reads, and nothing is recorded.

The envelope every event shares, the naming rule, and the consumer contract are on
[`events-reference.md`](./events-reference.md).

## The type list

<!-- generated: event-types. Run pnpm docs:generate to update it, never edit it by hand. -->

| Event                          | About         | Stream               | What it records                                                                         |
| ------------------------------ | ------------- | -------------------- | --------------------------------------------------------------------------------------- |
| `run.started`                  | Run           | run                  | A run began, with its kind, its agent, and its parent run if it has one                 |
| `run.completed`                | Run           | run                  | A run finished with an answer                                                           |
| `run.failed`                   | Run           | run                  | A run ended without an answer, with the reason                                          |
| `run.cancelled`                | Run           | run                  | A run was cancelled. A cancelled turn is written as `run.failed`. Whorl never writes it |
| `run.paused`                   | Run           | run                  | A run stopped to wait for a client-side tool's result or a person's approval            |
| `run.recovered`                | Run           | run                  | A later process found the run left open by a crash, and ended it or carried it on       |
| `run.status.changed`           | Run           | conversation         | A marker on the conversation that one of its runs changed state                         |
| `step.started`                 | Step          | run                  | One model call and its tool calls began                                                 |
| `step.completed`               | Step          | run                  | A step finished                                                                         |
| `step.failed`                  | Step          | run                  | A step ended without finishing, with the reason                                         |
| `context.assembled`            | Context       | run                  | The prompt a step sent, recorded so it can be rebuilt and checked                       |
| `context.compacted`            | Context       | run                  | Old turns were replaced by a summary to fit the context budget                          |
| `context.state.appended`       | Context state | run or conversation  | A hook, tool, or the host changed a slot                                                |
| `context.state.denied`         | Context state | run or conversation  | A slot change was refused by the slot's rules                                           |
| `model.request.started`        | Model         | run                  | A request to the model is about to go out                                               |
| `model.request.retried`        | Model         | run                  | A request failed with a retriable error and is going out again                          |
| `model.request.abandoned`      | Model         | run                  | A request whose process died was closed by recovery                                     |
| `model.response.completed`     | Model         | run                  | The model's full answer, with its usage                                                 |
| `model.response.failed`        | Model         | run                  | A request ended in an error, with any partial usage                                     |
| `model.output.delta`           | Model         | none, sent live only | A piece of answer text as it streams in                                                 |
| `model.reasoning.delta`        | Model         | none, sent live only | A piece of the model's reasoning as it streams in                                       |
| `message.appended`             | Message       | conversation         | A user or assistant message joined the conversation tree                                |
| `branch.created`               | Tree          | conversation         | An edit, regenerate, retry, or fork started a new branch                                |
| `path.moved`                   | Tree          | conversation         | The head moved to another message without adding one                                    |
| `conversation.agent.bound`     | Conversation  | conversation         | The conversation was bound to one named agent                                           |
| `conversation.archived`        | Conversation  | conversation         | The conversation was archived, so listings leave it out                                 |
| `conversation.unarchived`      | Conversation  | conversation         | The conversation was unarchived, so listings show it again                              |
| `conversation.deletion.marked` | Conversation  | conversation         | The conversation was marked for deletion                                                |
| `tool.call.requested`          | Tool          | run                  | The model asked for a tool call                                                         |
| `tool.call.authorized`         | Tool          | run                  | A tool call was allowed to run                                                          |
| `tool.call.denied`             | Tool          | run                  | A tool call was refused before it ran                                                   |
| `tool.call.started`            | Tool          | run                  | A tool call is about to run, saved first for a tool with outside effects                |
| `tool.call.completed`          | Tool          | run                  | A tool call's result                                                                    |
| `tool.call.failed`             | Tool          | run                  | A tool call threw or timed out                                                          |
| `tool.call.expired`            | Tool          | conversation         | A client-side tool call got no result in time                                           |
| `tool.arguments.delta`         | Tool          | none, sent live only | A piece of a tool call's arguments as they stream in                                    |
| `guardrail.evaluated`          | Guardrail     | run                  | A reply check's verdict on a step's text                                                |

<!-- end generated -->

Notes on the types that need them:

- **`run.started` carries `runKind` and, on an eval run, a [block](./glossary.md#block) saying what the [run](./glossary.md#run)
  re-ran.** The kinds are `conversation` and `eval`. A replayed run holds
  `sourceRunId` and `sourceConversationId`. A case-sourced
  run holds `sourceCaseRef`. Both may add experiment fields. A record cannot say "this is an eval" without saying of
  what. It also carries `agent`, the name of the agent that ran, when the [host](./glossary.md#host) named one
  ([`serving-several-agents.md`](./serving-several-agents.md)).
- **A sub-agent is `run.started` with `parentRunId` set.** Each sub-agent run has its own
  stream, and readers find children by `parentRunId`.
- **There is no generic `error` event.** Errors are a payload on the `*.failed` type of
  the thing that failed.
- **`message.appended` places the message and moves the [head](./glossary.md#head).** It carries
  `parentNodeId`, and a send at the current head writes this one event. An assistant
  message may also carry provider-bound parts: where a
  provider requires a signed reasoning block to continue a [turn](./glossary.md#turn), the block is stored
  verbatim on the [node](./glossary.md#node), tagged `internal`.
- **`path.moved` covers moves that append nothing**: a rewind, or a switch between two
  branches that both already have messages. Its payload is `{fromNodeId?, toNodeId}`.
  Audit reads "moved from X to Y" off the one
  record.
- **`branch.created` carries a `reason`**: `edit`, `regenerate`, `retry`, or `fork`. A reader
  that meets a reason it does not know keeps the fork point.
- **`context.assembled` fires once per step** and records everything that decided what
  the model saw. It is the largest payload in the system and has its own page:
  [`context-record.md`](./context-record.md).
- **`context.compacted` carries ranged substitutions**, an ordered list of
  non-overlapping `{fromNodeId, toNodeId, summaryNodeId}` entries, because a conversation
  can be summarized many times in parts. It also names the `runId` of the
  [sub-run](./glossary.md#sub-run) that wrote the summaries, so their cost is counted.
- **`model.request.started` is written before the request goes out.** It carries the
  provider, the model, and `renderedBytes`, the size of the payload sent. It carries no
  body, because `context.assembled` rebuilds the bytes from the conversation.
- **`model.request.retried` records one attempt that hit a service-level error and was
  tried again.** A rate limit, an overload, a server error, a dropped connection. The
  payload carries the attempt number, the failure's `code` and `message`, the HTTP
  `status` where the provider gave one, `retryAfterMs` where the provider named a wait,
  and `delayMs`, the wait the [adapter](./glossary.md#adapter) actually took. This is the record that
  explains a slow response. The response events carry an optional `retries` count. A
  request that runs out of retries ends in `model.response.failed`.
- **`run.recovered` and `model.request.abandoned` are written by recovery, never by the
  loop.** A host that starts calls `recoverRuns`, which finds runs that never ended.
  Each gets `run.recovered`, with `causedBy` naming the run's last event and
  `initiator: system`, listing every unfinished call and what recovery did with it. A
  request still open gets `model.request.abandoned`. Then the run either fails with
  `process-ended` or `request-abandoned`, or carries on with new steps.
  [`surviving-a-crash.md`](./surviving-a-crash.md#recovering-after-a-crash) covers
  recovery, and [`metrics.md`](./metrics.md#paused-cancelled-and-abandoned-runs) how an
  abandoned request is metered.
- **`model.response.completed` carries usage and stream timing.** `usage.normalized`
  holds the portable subset: `inputTokens`, `outputTokens`, `cacheReadTokens?`,
  `cacheWriteTokens?` and `reasoningTokens?`. Each adapter translates its provider's
  numbers into these meanings: `inputTokens` is input the cache did not cover, and
  `reasoningTokens` is a part of `outputTokens`. `usage.provider` holds the provider's
  raw usage object verbatim, because providers disagree about what they report. `firstTokenAt` and `lastTokenAt`
  sit beside them, measured by the model adapter. The output itself is on
  `message.appended`.
- **`model.response.failed` carries the partial output** the user already saw, the count
  of streamed [deltas](./glossary.md#delta), and whatever partial usage the provider
  reported. A number the provider never sent stays absent, and the metrics
  [projection](./glossary.md#projection) labels any estimate as an estimate. Nothing
  writes `run.cancelled`. A cancelled turn ends with `model.response.failed` and
  `run.failed`.
  [`streaming-and-interruption.md`](./streaming-and-interruption.md) covers what happens
  to the partial text.
- **`tool.call.started` is the intent record, written before the tool runs.** For an
  effectful tool the loop flushes it to disk and waits, so an effect can never happen
  without a durable record that it was attempted. Every `tool.call.started` carries an
  `idempotencyKey`, which Whorl passes to the tool. After a crash, a call
  to a tool that declares `honorsIdempotencyKey` is safe to run again, because the outside
  system drops the duplicate. For any other effectful tool nobody can tell from the log
  whether the effect happened. Recovery fails both unless the host carries the run on
  ([Recovering after a crash](./surviving-a-crash.md#recovering-after-a-crash)). A call that ran
  at the same time as others carries `batch`, which lists them
  ([`running-tools-at-once.md`](./running-tools-at-once.md#what-the-log-holds)).
- **`tool.call.completed` carries what the harness saw of the call**: the tool's name,
  the `result` the model read, `isError`, `durationMs`, and `fulfilledBy`. Nothing the
  handler did inside the call is on it. A host keeps its own record of that, keyed by
  `runId` and `toolCallId`
  ([`what-whorl-records.md`](./what-whorl-records.md)).
- **A tool's result can end the run, and three events say so.** `tool.call.completed`
  carries `endTurn`, the answer the result offered, as a text part, tagged `internal`
  when a guardrail checks endings. The answer lands as
  an assistant `message.appended` whose node names the call in `fromToolCall`, written
  with `initiator: system`. `run.completed` names the winning call in `endedBy`. No
  `model.request.started` or `model.response.completed` belongs to that answer. A record
  without these fields is a run a model's answer ended
  ([`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md)).
- **A tool's result can change [slots](./glossary.md#slot).** `tool.call.completed` carries `slots`, the
  writes the result asked for, so a [replay](./glossary.md#replay) can ask for them again. Each write then has
  its own `context.state.appended` or `context.state.denied`, written as `model`. On the
  run stream it carries the call's `toolCallId`. On the conversation stream its
  `causedBy` is the `tool.call.completed` event. A write to a slot the agent does not
  declare is denied on the run stream.
- **Logs from Whorl 0.1 to 0.4 can hold fields nothing writes today**: `spend`,
  `request`, `purpose`, `response` and `detail`, and runs of kind `call`. A reader ignores
  the fields and keeps a `call` run as it keeps any kind it does not know. No later kind
  may take the name `call`.
- **`tool.call.requested` carries the candidate set** where the model constructed one, so
  a client-fulfilled result can be checked against what was actually offered.
- **A tool outcome's payload may carry a `fixture` block**,
  `{sourceRunId, sourceToolCallId, matchTier}`, recording where a replayed run's result
  came from, so any consumer can render a replayed run with no eval-specific knowledge.
  The block lives on the payload's own `fulfilledBy` field, and
  `tool.call.failed` takes it too. A `system` fulfilment with no fixture block is the eval harness answering for itself: a
  declared stand-in result, or a failure saying nothing recorded matched.
- **`guardrail.evaluated` records allow and deny both.** A security review asks for proof
  the check ran. It carries the
  guardrail's `id` and `version`, the [step](./glossary.md#step) index, the `verdict` (`allow`, `replace`,
  `edit`, or `error` for a check that threw) and the host's `reasons`. It names what the
  check was given by id: `headNodeId` and `toolCallIds`. It also holds `durationMs`, how
  long the check took. On a replace, an edit or an error it keeps the model's text as
  `withheld`, tagged `internal`. On a replace or an edit the assistant message holds the
  guardrail's text with `initiator: system`. The client projection drops the event
  ([`checking-a-reply.md`](./checking-a-reply.md)).
- **`context.state.denied` records rejected slot operations**: permission failures, stale
  removals, and members outside the offered candidate set. A stale client is a bug worth
  surfacing, never a silent no-op.
- **`conversation.agent.bound` names the agent a conversation belongs to.** It carries
  `agent`, and the conversation writer writes it only at seq 1, in the same batch as the
  first message. The fold ignores one anywhere else, so a conversation never moves to
  another agent.
  [`serving-several-agents.md`](./serving-several-agents.md) has the rules.
- **`conversation.archived` and `conversation.unarchived` hide a conversation from
  listings and bring it back.** Neither carries a payload: who did it rides the
  envelope's `principal`. The later of the two decides, and neither freezes the
  conversation ([`conversation.md`](./conversation.md#archiving-a-conversation)).
- **`conversation.deletion.marked` starts deletion and freezes the conversation.** It
  carries a `reason` (`user-request`, `retention`, or `admin`). Who asked rides the
  envelope's `principal`. It carries no range, because deletion takes the whole
  conversation. Destruction itself writes no event, because it removes the [stream](./glossary.md#stream) that
  would need to hold one.
  [`deleting-a-conversation.md`](./deleting-a-conversation.md) has the lifecycle.
- **A score is a row, never an event.** The eval package stores each score in its own
  table ([`packages/whorl/src/eval/record.ts`](../packages/whorl/src/eval/record.ts)), because a score
  belongs to no run or conversation stream
  ([0011](./decisions/0011-scores-are-rows-not-events.md)).
