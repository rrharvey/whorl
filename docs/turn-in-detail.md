# A turn in detail

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/run/time-limit.ts packages/whorl/src/run/writer.ts packages/whorl/src/conversation/writer.ts examples/chat/** -->

This page follows one [turn](./glossary.md#turn) through Whorl's code, with every [event](./glossary.md#event) it writes
and the moment each one reaches the disk. Read it when you work on Whorl itself, or when you
need to know exactly what happens as a turn calls a tool, loses its connection or runs out of
time. [See what your agent did](./how-a-turn-runs.md) tells the same story in brief.

The example is [`examples/chat`](../examples/chat), a terminal chat program. It is the
[host](./glossary.md#host), the program that runs Whorl and talks to the user.

A [stream](./glossary.md#stream) is one ordered list of events in the [log](./glossary.md#log), each numbered by its own
counter, `seq`. A turn writes to two. The user's message and the answer go on the
**conversation stream**. Everything the [run](./glossary.md#run) does goes on a **run stream** that
`runTurn` opens for this turn alone.

## The pieces

| Name in the diagram | What it is                                                         |
| ------------------- | ------------------------------------------------------------------ |
| `host`              | `examples/chat/src/main.ts`, the terminal program                  |
| `conv`              | `ConversationWriter`, the one writer of the conversation stream    |
| `run`               | `RunWriter`, the writer of this turn's run stream                  |
| `policy`            | The default assembly policy, which picks what the model sees       |
| `renderer`          | `anthropic/messages@8`, which turns that choice into request bytes |
| `adapter`           | `anthropicAdapter`, which sends the request and reads the stream   |
| `store`             | `SqliteDriver`, the database file that holds every stream          |

Each [writer](./glossary.md#writer) hands out `seq` numbers and holds events in memory until it [flushes](./glossary.md#flush) them.
To flush is to write the held events to disk and wait until the disk confirms them. A
crash can lose anything that has not been flushed.

## One turn, start to end

```mermaid
sequenceDiagram
    autonumber
    actor user as You
    participant host
    participant conv
    participant run
    participant policy
    participant renderer
    participant adapter
    participant store

    user->>host: types a line
    host->>conv: appendMessage(user)
    conv->>store: message.appended, flush 1
    host->>run: runTurn
    run->>store: open the run stream
    run->>run: hold run.started, step.started
    run->>policy: decide
    policy-->>run: blocks and the choices made
    run->>renderer: render
    renderer-->>run: request bytes
    run->>run: hold context.assembled with the hash
    run->>store: model.request.started, flush 2
    run->>adapter: send
    loop each piece of text
        adapter-->>run: a piece of text
        run-->>host: model.output.delta, never stored
        host-->>user: prints it
    end
    adapter-->>run: reply, usage, stop reason
    run->>run: hold model.response.completed
    run->>conv: appendMessage(assistant)
    conv->>store: message.appended, flush 3
    run->>store: step.completed, run.completed, flush 4
    run-->>host: run id, usage
```

The conversation's message tree is never stored. `openConversation` rebuilds it from the
conversation stream each time it opens, which is why the chat picks up where it left off
after a restart. [Conversation](./conversation.md) explains the tree.

### Why each flush happens where it does

- **Flush 1, the user's message.** The conversation moves forward only after the message
  is on disk. If the flush fails, nothing changed.
- **Flush 2, before the request goes out.** A request costs money. If the process dies
  mid-request, the log still shows the request, so recovery can close it and the cost
  figures can count it.
- **Flush 3, the answer.** The user already watched the answer appear. Losing it would
  make the screen and the log disagree, which is the one thing Whorl exists to prevent.
- **Flush 4, the end of the step.** Everything else in the step is written together.
  A crash loses at most the end of the current step.

`runTurn` holds `context.assembled` before it checks the request's size and before it
sends it. A step that fails for being too big still leaves a record of what it tried to
send, and that is the step someone will want to read back.

## When the model calls a tool

Ask the chat "what time is it in Tokyo" and the turn takes two steps. After the first
step's reply, the loop writes these events for each tool call:

1. `tool.call.requested`, with the arguments the model chose.
2. `tool.call.started`. For an [effectful tool](./glossary.md#effectful-tool), one that changes something in the world,
   the loop flushes this event and waits before the tool runs. Without that record, a
   crash would leave nobody able to say whether the change happened.
3. `tool.call.completed` or `tool.call.failed`, with the result the model will read.

The result becomes a message on the conversation stream like any other. The second step
then builds the context again, with the call and its result in it, and calls the model.

A step with several calls runs them one at a time, in the order the model asked. Calls in
a row whose tools set `concurrent` run at the same time instead, and their results still
join the conversation in the model's order.

A tool's result holds `content`, which the model reads. It may also set `isError`, attach
`files` for the model to see, change [slots](./glossary.md#slot) with `slots`, or end the turn with
[`endTurn`](./ending-a-turn-from-a-tool.md). Anything else a tool wants kept, such as the options it weighed, goes in the host's own
store under the call's `runId` and `toolCallId`. [What Whorl records](./what-whorl-records.md)
explains that split.

## When the stream breaks

If the connection to the model drops partway, the loop writes `model.response.failed`
with whatever arrived. If some text arrived, the user has already read it, so the loop
adds it to the conversation marked `interrupted`. If nothing arrived, it adds no message,
because an empty answer would be a message that never happened. Then it writes
`step.failed` and `run.failed`.

A turn also fails with `stale-head` when someone else moved the conversation while the
model was answering. The [head](./glossary.md#head) is the message the conversation currently ends on. The
answer has nowhere to go, and the loop records that and stops.

## When a turn runs out of time

A turn has no time limit unless the agent sets one. Three optional limits, each in
milliseconds, stop work that hangs:

- **`turnTimeoutMs`** bounds the turn's working time. When it fires, the run ends with
  `run.failed`, code `turn-timeout`. Time the run spends paused, waiting for an approval
  or a client-side tool, does not count, so a person who answers late does not find the
  turn already over. A resumed run starts with the working time its earlier events show.
  A run that recovery carries on after a crash does the same, and the time the process
  lay dead does not count either.
- **`modelCallTimeoutMs`** bounds each model request, with the provider's own retries
  inside it. When it fires, the run ends with code `model-call-timeout`, and text that
  already arrived is kept the way a broken stream keeps it.
- **`toolTimeoutMs`** bounds each tool call, and a tool's own `timeoutMs` wins over it.
  When it fires, the call ends with `tool.call.failed`, code `tool-timeout`. The model
  reads that failure like any other tool error, and the run goes on. For an effectful
  tool the message says the call may still have finished, because Whorl cannot know.

A limit aborts the signal the work was handed, and Whorl stops waiting at once. A host's
own cancel aborts the same signal but still waits for the work to stop. A handler that
ignores its signal keeps running after its limit, and its answer is dropped. A model
request gets half a second after its limit to hand back the text it holds.
[Record 0068](./decisions/0068-a-turn-a-model-call-and-a-tool-call-can-each-have-a-time-limit.md)
explains the choices.

## How a turn ends

`runTurn` returns a result whose `status` says how the turn ended. Check `status` and
TypeScript narrows the result to the fields that case carries.

- **`'completed'`:** the answer is the conversation's new head, and `response` holds the
  last model response.
- **`'failed'`:** `code` and `message` say why, and `head` names the partial answer when
  one reached the conversation.
- **`'suspended'`:** the run waits on the call named by `toolCallId`. `waitingFor` says
  for what: `result` for a client-side tool, or `approval` for a call a person must
  approve first ([`approving-tool-calls.md`](./approving-tool-calls.md)).
