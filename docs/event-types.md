# Event types

<!-- covers: packages/whorl/src/events/** packages/whorl/src/run/events.ts packages/whorl/src/conversation/events.ts -->

An [event](./glossary.md#event) is one entry in Whorl's [log](./event-log.md), the record of
everything an agent does. Use this page to look one up: when a name in the dev tools or a command's
output means nothing to you, or when you write code that reads the log yourself.

A name such as `tool.call.started` has two parts: the thing, `tool.call`, and what happened to it,
`started`. So code can handle a whole family by the start of its name. The page has the table of
every type, then notes on the types whose contents would surprise you. [The API
reference](./reference/api/@rharvey/whorl/events.md#whorlevent) has the exact fields of each.

## Three things that are easy to get wrong

- **There is no general `error` event.** A failure is on the type that failed, such as
  `model.response.failed` or `tool.call.failed`.
- **A sub-agent's work is an ordinary [run](./glossary.md#run)** whose events name the run that
  started it in `parentRunId`.
- **Some events are saved before the work they describe.** `model.request.started` goes in before
  the request is sent, and `tool.call.started` before a tool with outside effects runs. An event
  like that with nothing after it means the server died in the middle.

## Four rules for reading events

- **Ignore what you don't know.** Skip types and fields you don't recognize. Whorl adds both without
  calling it a breaking change.
- **Drop the second copy of an `id`.** Whorl may deliver an event twice, and never skips one. Code
  that adds up a cost must not count it twice.
- **Expect `causedBy` to point at nothing sometimes.** It names the event that led to this one, and
  a crash can lose that one.
- **Refuse a higher `ev` than you know.** It changes only when the rules for reading an event
  change. The `v` beside it is the version of one type's payload, and `decodeEvent` turns an old
  payload into the current shape.

## What every event carries

| Field                                | What it holds                                                      |
| ------------------------------------ | ------------------------------------------------------------------ |
| `id`, `type`                         | A unique id, and the name from the table below                     |
| `tenantId`, `conversationId`         | Whose event it is                                                  |
| `runId`, `stepId`, `toolCallId`      | What it belongs to. An event about the conversation has no `runId` |
| `seq`                                | Its place in its stream, counting from 1                           |
| `ts`                                 | The time, for people to read. Use `seq` for order                  |
| `causedBy`, `traceId`, `parentRunId` | What led to it, and which trace and run it is part of              |
| `initiator`                          | What kind of actor did it: `model`, `user` or `system`             |
| `principal`                          | Which person, as the id your server gave. Never a name or an email |
| `fulfilledBy`                        | Who answered a tool call that waited                               |

Only order within one stream means anything. Don't compare `seq` between a run and its conversation.

Text and files are in [`ContentPart`](./reference/api/@rharvey/whorl/events.md#contentpart) values.
Each has a size, a hash and tags that say what it is: `user-content`, `model-output`, `tool-io`,
`internal` or `secret`. Treat a part with no tags as private. Large content and files are stored
apart, and the part points to them with a `uri`.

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
| `run.progress`                 | Run           | none, sent live only | What a tool, hook, reply check or resolver says it is doing                             |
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

## Notes on some types

### Runs and steps

- **`run.started`** carries `runKind`, which is `conversation` or `eval`. An eval run also says what
  it re-ran.
- **`run.cancelled` is never written.** A run the user stops ends with `run.failed` and the code
  `cancelled`.
- **`run.completed`** names a tool call in `endedBy` when a
  [tool ended the turn](./ending-a-turn-from-a-tool.md) and no model wrote the answer.
- **`run.progress`** is what your code [tells the user's
  page](./react.md#show-what-your-agent-is-doing) while it works. It names a tool call only when a
  tool sent it. It is never in the log, and no other event repeats it, so nothing may depend on it.
- **`run.recovered`** is written after a crash, by `recoverRuns`. It lists each call that never
  finished and what was done about it
  ([Crash recovery](./crash-recovery.md#recovering-after-a-crash)).

### Context

- **`context.assembled`** is written once for each step and is the biggest event.
  [The context record](./context-record.md) describes it.
- **`context.compacted`** lists which messages a summary stands in for. Its `runId` is the run that
  wrote the summary, so its cost is counted.
- **`context.state.denied`** is a write to a [slot](./glossary.md#slot) that the slot's rules
  refused.

### Model calls

- **`model.request.started`** carries the provider, the model and the request's size. The body isn't
  saved, because the context record is enough to build it again.
- **`model.request.retried`** carries the failure, the wait asked for in `retryAfterMs`, and the
  wait taken in `delayMs`. Look here when an answer was slow.
- **`model.response.completed`** carries the token counts. In `usage.normalized`, `inputTokens`
  leaves out what was read from or written to the cache, and `reasoningTokens` is part of
  `outputTokens`. `usage.provider` is what the service itself reported. `firstTokenAt` and
  `lastTokenAt` give the timing.
- **`model.response.failed`** carries the text that arrived before the failure. A count the service
  never sent is left out.
- **`model.request.abandoned`** means the process died while waiting. The service may still charge
  for it.

### Messages and branches

- **`message.appended`** adds a message under `parentNodeId` and makes it the newest. The model's
  signed reasoning is kept here too, when the service needs it back.
- **`path.moved`** is a switch to another branch, or a step back, with no new message.
- **`branch.created`** has a `reason`: `edit`, `regenerate`, `retry` or `fork`.

### Tool calls

- **`tool.call.started`** carries an `idempotencyKey`, which stays the same if the call runs again.
  A call that ran beside others lists them in `batch`.
- **`tool.call.completed`** carries the result the model read, `isError` and `durationMs`. It says
  nothing of what the tool did inside. [Record that yourself](./host-records.md). It also carries
  `endTurn` and `slots` when the result set them.
- **`fixture`**, inside a result's `fulfilledBy`, means an [eval](./evals.md) reused a recorded
  result.

### The conversation, and reply checks

- **`conversation.agent.bound`** can only be a conversation's first event, so a conversation never
  changes agents.
- **`conversation.deletion.marked`** has a `reason`: `user-request`, `retention` or `admin`. Erasing
  the data later writes no event, because the stream is gone by then.
- **`guardrail.evaluated`** is written when a check passes as well as when it doesn't. Text a check
  replaced is kept in `withheld`.

Logs from Whorl 0.1 to 0.4 can hold `spend`, `request`, `purpose`, `response` and `detail`, and runs
of kind `call`. Nothing writes them today, and a reader ignores them.
