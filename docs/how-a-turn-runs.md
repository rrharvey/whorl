# How a turn runs

This page walks through what happens when you send whorl one message and it streams one
answer back, using [`examples/chat`](../examples/chat) as the concrete host. The other
docs explain design choices. This one shows the machinery in motion, in order.

The short version: two streams do all the work. Your message lands on the **conversation
stream** first, and the head of the conversation tree moves only after that write reaches
disk. Then `runTurn` opens a second stream just for this turn, the **run stream**, and
records everything the turn does there: the run started, a step started, the exact
context assembled for the model, the model call, any tool calls, and how it all ended.
The answer goes back onto the conversation stream through the same path your question
took.

Three details carry most of the design:

- **Streaming text never touches the log.** Each token delta goes straight to your
  terminal and is gone. The log stays gapless because nothing droppable ever got a
  sequence number.
- **`runTurn` records `context.assembled` before it sends the request.** Even a step that
  fails leaves a record of exactly what it tried to send, and `/verify` can rebuild the
  request bytes from that record and check them against a stored hash.
- **A tool call just adds a step.** The model asks, the tool runs, the result joins the
  transcript, and the loop assembles context again.

Everything below is the current code. The last section lists what the chat example
deliberately leaves out.

## The cast

| In the diagrams | What it is                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `host`          | `examples/chat/src/main.ts`: the terminal program. Host code, and none of it framework code            |
| `conv`          | `ConversationWriter`: the only thing that moves the head (the node the conversation currently ends on) |
| `run`           | `RunWriter`: the run's own stream, plus the borrowed `conv`                                            |
| `policy`        | `whorl/default@8`: the default assembly policy                                                         |
| `renderer`      | `anthropic/messages@5`: blocks in, Messages API bytes out                                              |
| `adapter`       | `anthropicAdapter`: the SDK call and the stream                                                        |
| `tools`         | A `toolRegistry` holding one read-only tool, `current_time`                                            |
| `store`         | `SqliteDriver`: one database file holding every stream                                                 |

Each writer owns a `LogWriter` in front of the driver. The `LogWriter` hands out `seq`
numbers (each stream's own sequence counter) in order and buffers the bytes. Nothing
reaches disk until someone calls `flushThrough`. When a diagram below says `stage`, it
means append to that buffer. Two streams are in play and their `seq` spaces are separate:
the conversation stream, and one run stream per turn.

The chat example also starts three readers: the metrics projection, the audit projection,
and a diagnostics reader. None of them appears in the diagrams below, and their absence
is the point. Each one follows the conversation on its own, reads the same log the turn
writes, and keeps its own place. The turn never hands them anything.

## Opening the conversation

Order matters here. `openConversation` mints the epoch before it folds the tree, so
nobody can append into the gap between the two. (An epoch is a number the driver hands
out each time a stream is opened for writing. The driver rejects writes made under any
older epoch, which is how "one writer per stream" gets enforced instead of assumed.)

```mermaid
sequenceDiagram
    autonumber
    participant host
    participant conv
    participant store

    host->>conv: openConversation(store, scope)
    conv->>store: open(conversation stream)
    Note right of store: epoch = epoch + 1<br/>any older writer's writes are now rejected
    store-->>conv: durableSeq
    conv->>store: read every event up to durableSeq
    store-->>conv: message.appended, branch.created, path.moved
    Note right of conv: foldStream replays them<br/>into the tree and its head
    conv-->>host: writer, tree, head
```

The tree is never stored. `foldStream` rebuilds it from the conversation stream every
time, which is why quitting the chat and starting it again resumes where you left off
with nothing held in memory.

## One turn, no tool call

Four fsyncs, for four different reasons. They are marked below. (An
fsync is the call that makes the operating system put buffered bytes on the physical
disk. Until it returns, a crash can still lose them.)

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
    participant api as Messages API
    participant store

    user->>host: types a line

    rect rgba(130, 130, 130, 0.12)
    Note over host,store: the question lands first, on the conversation stream
    host->>conv: appendMessage(role user, expectedHeadNodeId)
    conv->>store: append message.appended, seq assigned
    conv->>store: flushThrough (fsync 1)
    Note right of conv: only now does applyEvent move the head.<br/>a failed flush leaves it where it was
    conv-->>host: ok, eventId
    end

    host->>run: runTurn, causedBy the question
    run->>store: open(run stream)
    Note right of run: a new stream, its own seq space.<br/>conv is borrowed, never reopened:<br/>reopening would push this handle out
    run->>run: stage run.started, step.started

    rect rgba(130, 130, 130, 0.12)
    Note over run,renderer: pick, decide, render, hash, record, then check the size
    run->>run: stepSettings(stepIndex, toolCalls, path), when the host gave one
    run->>policy: decide(currentPath, model, sampling, config)
    policy-->>run: blocks, deviations, recipe
    run->>renderer: render(model, blocks, sampling, tools, toolChoice)
    renderer-->>run: request bytes
    run->>run: stage context.assembled with renderedHash
    run->>run: measure bytes against budgetLimit
    end

    run->>run: stage model.request.started
    run->>store: flushThrough (fsync 2)
    Note right of run: the request is spend.<br/>it reaches disk before it goes out
    run->>adapter: send(request, onDelta)
    adapter->>api: messages.stream

    loop every text or thinking delta
        api-->>adapter: content_block_delta
        adapter-->>run: onDelta
        run-->>host: model.output.delta (transient, never logged)
        host-->>user: prints it
    end

    api-->>adapter: final message
    adapter-->>run: parts, usage, stopReason, reasoning
    run->>run: stage model.response.completed

    rect rgba(130, 130, 130, 0.12)
    Note over run,store: the answer becomes a node, through the same path the question took
    run->>conv: appendMessage(role assistant, expectedHeadNodeId as before)
    conv->>store: append message.appended
    conv->>store: flushThrough (fsync 3)
    conv-->>run: ok, head, seq
    end

    run->>run: stage step.completed, run.completed
    run->>store: flushThrough (fsync 4, the run stream's second this step)
    run->>store: close(run stream)
    run-->>host: runId, head, usage
    host-->>user: tokens in, tokens out, deltas, ms
```

Three things in there are the point of the whole design.

**A delta never takes a `seq`.** It goes straight to the host's sink and is gone. That
keeps the durable log gapless: nothing droppable was ever numbered. The text scrolling
past in your terminal exists nowhere else.

**`runTurn` stages `context.assembled` before the size check and before the send.** A
step that fails for being too big still leaves a record of what it tried to send, and a
step that failed that way is exactly the one somebody will want to read back.

**The run's own events buffer, with one exception.** Everything the step stages after
the request flushes once, at the step's end. A crash loses the tail of the current step
and nothing older. `model.request.started` flushes on its own before the send, because a
request is spend, and a process that dies mid-request must leave a record that recovery
can find and the meter can count. The two message appends get flushed immediately too,
because losing a message the user already watched appear is the exact divergence this
design exists to stop.

## When the model calls a tool

Ask the chat "what time is it in Tokyo" and the turn takes two steps. The example
registers `current_time` precisely so the loop has a reason to go around twice.

The order inside the step, straight from `packages/run/src/loop.ts`:

```
pick step settings → decide → render → renderedHash → stage context.assembled → hard-limit check
       → model.request.started (flushed and awaited)
       → send → model.response.completed → guardrail.evaluated, when the step is covered
       → message.appended (flushed immediately)
       → no calls? step.completed, run.completed, done
       → per call: tool.call.requested
                 → tool.call.started (flushed and awaited, when effectful)
                 → execute
                 → tool.call.completed | .failed → append the tool node
       → a result offered endTurn? append the answer, step.completed, run.completed, done
       → step.completed → next step
```

So the run stream grows `tool.call.requested`, `tool.call.started`,
`tool.call.completed`, and then a second `step.started`. The tool's result becomes a
node on the conversation stream like any message, and the second step assembles context
again with the call and its result in the transcript.

A handler's `ToolResult` is `content`, which the model reads, and an optional `isError`.
The tool node is built from `content` alone, and `tool.call.completed` records it as
`result`. Anything else the handler wants kept, such as the options it weighed, goes in
the host's own store under the call's `runId` and `toolCallId`.

A result may also carry `endTurn` with text the host wrote. Then the loop appends that
text as the answer once the step's calls have run, and the run completes with no second
model call. [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) covers it.

A host that passes a `guardrail` gets one more stop. On a step the guardrail covers, the
loop holds the text back until `check` has judged it, and stores what the verdict says.
[`checking-a-reply.md`](./checking-a-reply.md) covers it.

One flush in that list matters more than all the others. Before an **effectful** tool
runs (one that changes the world: writes a record, spends money), the loop writes its
`tool.call.started` to disk and waits for the write to land. A failed flush halts the
run before the tool executes. The reason: an effect with no record of the intent is the
one failure that crash recovery can never reconcile, because nobody can say afterwards
whether the effect happened. `current_time` is read-only, so it skips the wait.

The second step's `context.assembled` also gets smaller. Its recipe (the record of every
decision the assembly made, carried on `context.assembled`) stores `systemPrompt` and
`tools` as pointers (the hash plus the `seq` of the step that stated the value in full)
instead of restating them. `/verify` follows each pointer, one hop
and no further, and checks the pointer's hash against the statement it names.

## Choosing settings per step

A turn names one `model` and one `sampling` block, and by default every step uses them.
A host that wants a fixed-shape turn also passes `stepSettings`, a function the loop
calls once per step. Take a support turn: step 0 must call one routing tool on a cheap
model, and step 1 must answer on a stronger model with no tools at all. Without this, a
model that skips the routing tool or calls it twice is a failure the host has to catch.

The loop calls the function after the step's hooks and before assembly. The function
gets the step index, the names of the tool calls the run has asked for so far, and the
path assembly is about to read. It returns any of `model`, `sampling`, `toolChoice`,
`systemPrompt` and `tools`. Anything it leaves out falls back to the turn's own value. A `toolChoice` is `auto`,
`any` (call some tool), `tool` with a name (call that one), or `none`. A step that names
a tool the run does not offer fails with `tool-choice-not-offered` before any model
call, so the record says which step asked for what.

A step's `systemPrompt` replaces the assembly's for that step. The support turn above
gives its routing step instructions about the tool, and its answer step instructions about
the reply, and neither step reads the other's. The loop hands the step's prompt to the
assembly policy as the config's own `systemPrompt`, so the default policy and a custom one
both use it unchanged. Each prompt starts its own cached prefix at a provider that caches
by prefix, because the system prompt comes first in the request. Two steps with two
prompts share no cache with each other.

A step's `tools` names the tools it offers, from the run's own. The model sees only
those, the record states only those, and a call to a declared tool the step left out is
denied with `tool-not-offered`. A step that answers about one note can offer the tool that
edits it and not the one that searches. A name the run doesn't declare fails the step with
`tool-not-declared`.

`context.assembled` records each step's model, sampling, tool choice and system prompt
with its version. The loop
writes `toolChoice` itself, because it changes the request and never the blocks the
policy builds. `/verify` and eval replay both read these values off the record, and
neither calls the function again. `resumeTurn` does call it, for the steps after a
suspension. It rebuilds the tool call names from the run's `tool.call.requested`
events, so the function sees the list the live run would have passed.

The Anthropic renderer writes `tool_choice` only when a step set one. The Messages API
refuses a forced call (`any` or `tool`) while thinking is on. So a step that forces a
call goes out with thinking turned off, and every other step keeps the setting where
the model decides how much to think. Newer models refuse forced calls outright. On
those, a forcing step fails at the provider, and the host should use `auto` with an
instruction instead.

On `auto` the model may answer in words and skip the call. A step that sets
`requireToolCall` makes that answer a miss. The loop does not end the run on it. It
keeps the words off the conversation, records them as `missedToolCall` on the step's
`model.response.completed`, and runs the next step from the same path. The function
sees the same tool call names one step later, so the host can tell and pick a second
try, such as a forced call on a model that allows one. `maxSteps` still caps the run.
A tool handler gets its `stepIndex` too, so a tool can record that it ran on a later
step than expected.

A step can also turn thinking off by putting `thinking: 'off'` in its sampling. A short
answer step needs this. With a small output ceiling, the model can spend every token
thinking and stop before it writes any text. A larger ceiling makes that rarer and costs
more. `effort` still goes out with thinking off, because it also shapes how long the
answer runs. The ask is part of the step's sampling, so `context.assembled` records it
and a rebuild sends the same bytes.

## When the stream breaks

The run treats partial output the user already read as a fact, never as a failed attempt
to throw away.

```mermaid
sequenceDiagram
    autonumber
    participant run
    participant adapter
    participant conv
    participant store

    adapter --x run: ModelStreamError with the partial response
    run->>run: stage model.response.failed with parts, deltaCount, usage

    alt something arrived
        run->>conv: appendMessage(assistant, interrupted true)
        conv->>store: append and flush
        conv-->>run: ok, head
    else nothing arrived
        Note right of run: no node. an empty assistant turn<br/>would be a message that never happened
    end

    run->>run: stage step.failed, run.failed
    run->>store: flushThrough
    run-->>run: ok false, code, message, head
```

A stale head gets the same shape without the model error. If you forked the conversation
while the model was answering, `appendMessage` comes back `{ok: false}` and the turn
fails with `stale-head`. The turn invents no regeneration. It records that the answer
had nowhere to go.

## Reading it back

`/log` reads the run stream and prints it. `/verify` is the claim the whole design rests
on: the log never stored the request bytes, but it stored enough to produce them again.

```mermaid
sequenceDiagram
    autonumber
    actor user as You
    participant host
    participant store
    participant policy
    participant renderer

    user->>host: /verify
    host->>store: readStream(run scope, runId)
    store-->>host: the run's events
    host->>host: for each context.assembled: read the recipe,<br/>resolve any pointer to its full statement
    host->>policy: replay(path to headNodeId, recipe, deviations)
    Note right of policy: no estimator runs.<br/>the recorded decisions are applied,<br/>never made again
    policy-->>host: the same blocks
    host->>renderer: render
    renderer-->>host: bytes
    host->>host: renderedHash(bytes) vs recipe.renderedHash
    host-->>user: match, or the record and the code have drifted
```

`/verify` rebuilds every step, and the second step of a tool-call turn is the
interesting one: its recipe points back at the first step for the prompt text and the
tool declarations, and the rebuild follows those pointers and checks their hashes. Every
input that changes the bytes comes off the record, the tools included, so the rebuild
needs no tool registry at all. Each step's model, sampling and tool choice come off the
record too, so a turn whose steps chose different settings rebuilds the same way. A
match means the recorded hash covers the exact payload the model saw. A mismatch is worth more than an error would be: it says the record and
the code have drifted apart, which is the thing that would otherwise go unnoticed.

One input stays outside the record: `budgetLimit`. `replay` applies the recorded
decisions and runs no size estimator, so the limit cannot reach the rebuilt bytes.

## What the chat example leaves out

The framework carries more than this walkthrough shows. The chat example keeps its
surface small on purpose, so these stay out of the diagrams:

- **Slots.** A slot is named state shown to the model outside the transcript. The chat
  declares none, so the recipe's slot fields stay empty.
  [`conversation.md`](./conversation.md) covers them.
- **Compaction.** A summary is a sub-run with its own `run.started` and its own recorded
  spend. The chat never runs long enough to need one.
- **A tool's own spend.** A tool that calls a model or a paid service does so where whorl
  cannot see, so the host records that call in its own store. `current_time` spends
  nothing.
  [`what-whorl-records.md`](./what-whorl-records.md) covers it.
- **Whose turn a tool serves.** Beside the arguments, every handler gets the run's
  tenant and conversation (`context.scope`), its `runId`, the `principal` it acts for,
  and the `path` from the first message to the head. One registry serves every turn, so
  these fields are how a handler knows whose data to read.
  [`hosting.md`](./hosting.md#what-a-tool-handler-is-told) covers them.
- **Suspension.** A tool the host does not run locally suspends the run between steps:
  `runTurn` returns `{ok: 'suspended'}` with the tool call's id, and `resumeTurn`
  continues the run when the answer arrives. The chat's one tool runs locally, so the
  chat only prints the suspended case, and never produces it.
- **Branching and deletion over HTTP.** The chat is a terminal program holding its own
  writer. [`packages/http`](../packages/http) exposes all four conversation commands as
  routes for real clients. [`event-log.md`](./event-log.md#commands-that-change-a-conversation)
  covers the command surface.
