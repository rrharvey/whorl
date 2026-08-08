# A conversation, turn by turn

The other docs argue about design. This one just shows what actually runs today, in order,
for one message typed into [`examples/chat`](../examples/chat) and one answer streamed back.

Everything here is stage 3 of the [implementation plan](./implementation-plan.md): one step
per run, no tools, no slots, no compaction. The [last section](#what-is-not-here-yet) lists
what will change the picture when it lands.

The cast:

| In the diagrams | What it is                                                             |
| --------------- | ---------------------------------------------------------------------- |
| `host`          | `examples/chat/src/main.ts` — the terminal program, not framework code |
| `conv`          | `ConversationWriter` — the only thing that moves the head              |
| `run`           | `RunWriter` — the run's own stream, plus the borrowed `conv`           |
| `policy`        | `whorl/default@1` — the default assembly policy                        |
| `renderer`      | `anthropic/messages@1` — blocks in, Messages API bytes out             |
| `adapter`       | `anthropicAdapter` — the SDK call and the stream                       |
| `store`         | `SqliteDriver` — one database file holding every stream                |

Each writer owns a `LogWriter` in front of the driver. It hands out `seq` numbers in order
and buffers the bytes; nothing reaches disk until someone calls `flushThrough`. Two streams
are in play and their `seq` spaces are separate: the conversation stream, and one run stream
per turn.

## Opening the conversation

Order matters here. The epoch is minted before the tree is folded, so nobody can append into
the gap between them.

```mermaid
sequenceDiagram
    autonumber
    participant host
    participant conv
    participant store

    host->>conv: openConversation(store, scope)
    conv->>store: open(conversation stream)
    Note right of store: epoch = epoch + 1<br/>any older writer is now fenced
    store-->>conv: durableSeq
    conv->>store: read every event up to durableSeq
    store-->>conv: message.appended, branch.created, path.moved
    Note right of conv: foldStream replays them<br/>into the tree and its head
    conv-->>host: writer, tree, head
```

The tree is not stored. It is a fold over the conversation stream, which is why quitting the
chat and starting it again resumes where you left off with nothing held in memory.

## One turn

Three fsyncs, in three places, for three different reasons. They are marked below.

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
    conv->>store: flushThrough — fsync 1
    Note right of conv: only now applyEvent moves the head.<br/>a failed flush leaves it where it was
    conv-->>host: ok, eventId
    end

    host->>run: runTurn, causedBy the question
    run->>store: open(run stream)
    Note right of run: a new stream, its own seq space.<br/>conv is borrowed, never reopened —<br/>a second handle would fence it
    run->>run: stage run.started, step.started

    rect rgba(130, 130, 130, 0.12)
    Note over run,renderer: decide, render, hash, record — in that order
    run->>policy: decide(currentPath, config)
    policy-->>run: blocks, deviations, recipe
    run->>renderer: render(model, blocks, sampling)
    renderer-->>run: request bytes
    run->>run: stage context.assembled with renderedHash
    run->>run: measure bytes against budgetLimit
    end

    run->>run: stage model.request.started
    run->>adapter: send(request, onDelta)
    adapter->>api: messages.stream

    loop every text or thinking delta
        api-->>adapter: content_block_delta
        adapter-->>run: onDelta
        run-->>host: model.output.delta — transient, never logged
        host-->>user: prints it
    end

    api-->>adapter: final message
    adapter-->>run: parts, usage, stopReason, reasoning
    run->>run: stage model.response.completed

    rect rgba(130, 130, 130, 0.12)
    Note over run,store: the answer becomes a node, through the same path the question took
    run->>conv: appendMessage(role assistant, expectedHeadNodeId as before)
    conv->>store: append message.appended
    conv->>store: flushThrough — fsync 2
    conv-->>run: ok, head, seq
    end

    run->>run: stage step.completed, run.completed
    run->>store: flushThrough — fsync 3, the run stream's only one
    run->>store: close(run stream)
    run-->>host: runId, head, usage
    host-->>user: tokens in, tokens out, deltas, ms
```

Three things in there are the point of the whole design.

**Deltas never take a `seq`.** They go straight to the host's sink and are gone. That is what
keeps the durable log gapless — nothing droppable was ever numbered — and it is why the text
scrolling past in the terminal exists nowhere else.

**`context.assembled` is staged before the payload is sent, and before the size check.** A
step that fails for being too big still leaves a record of what it tried to send.

**The run's own events buffer and flush once.** One fsync per step. A crash loses the tail of
the current step and nothing older. The two message appends do not get that treatment,
because a message the user watched appear and the log then lost is the exact divergence this
design exists to stop.

## When the stream breaks

The interesting part is that partial output the user already read is treated as a fact, not
as a failed attempt to be thrown away.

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

A stale head gets the same shape without the model error: if you forked while the model was
answering, `appendMessage` comes back `{ok: false}` and the turn fails with `stale-head`.
Stage 3 does not invent regeneration; it records that the answer had nowhere to go.

## Reading it back

`/log` reads the run stream and prints it. `/verify` is the claim the design rests on — the
log never stored the request bytes, but it stored enough to produce them again.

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
    host->>host: find context.assembled, read the recipe
    host->>policy: replay(path to headNodeId, recipe, deviations)
    Note right of policy: no estimator runs.<br/>the recorded decisions are applied,<br/>not made again
    policy-->>host: the same blocks
    host->>renderer: render
    renderer-->>host: bytes
    host->>host: renderedHash(bytes) vs recipe.renderedHash
    host-->>user: match, or the record and the code have drifted
```

One asymmetry is worth seeing. Everything above comes off the record except the assembly
config — the system prompt text is not in the log, so the rebuild trusts the host to hand
back what it sent. The chat example keeps that promise by holding the config in one constant
used by both the turn and `/verify`.

## What is not here yet

Each of these adds to the diagrams rather than changing what is already in them.

- **Tools.** Step 0 stops being the only step. A `tool` block joins the transcript, the loop
  gains a reason to run again, and a client-side tool suspends the run between steps.
- **Slots.** `decide` starts folding operations along the path, and the recipe's slot fields
  start carrying something.
- **Compaction.** A summary is a sub-run with its own `run.started` and its own spend, and
  the recipe gains substitutions.
- **Projections.** Nothing reads the log today except the chat's `/log` and `/verify`. Audit,
  metrics, and the client stream are all folds over the same events.
