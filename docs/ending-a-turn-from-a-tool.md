# Ending a turn from a tool

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/tools/** -->

A [run](./glossary.md#run) normally ends when the model answers with no tool call. So after a [step](./glossary.md#step)'s tools
run, the loop always asks the model again. A [host](./glossary.md#host) that already knows what to say once a
tool has run still pays for that model call. Take a notes app whose search finds
nothing. The answer is one fixed sentence, and a model step to write it costs money and
time and can still say the wrong thing.

A tool handler can end the [turn](./glossary.md#turn) instead. Its `ToolResult` carries
`endTurn: { text }` beside `content`. Once every call in the step has run, the loop
writes `text` as the assistant's answer and completes the run. No model step follows.

Four things keep the record honest:

- The `tool` node still holds `content`, so a later turn's model reads the result like
  any other.
- The answer is an assistant node whose `fromToolCall` names the call, appended with
  `initiator: system`. No `model.request.started` or `model.response.completed` sits
  behind it.
- `tool.call.completed` records the offered text as `endTurn`, and `run.completed`
  names the call that ended the run in `endedBy`.
- A [replay](./glossary.md#replay) reads `endTurn` back off the recording, so a replayed run ends at the same
  place and asks the model the same number of times.

The handler decides at run time, from its own result. A per-step setting could not do
that, because the host only knows the answer is fixed after the tool has looked.

## What the run writes

Here is the run stream for a turn whose one tool call ends it:

```
run.started
step.started → context.assembled → model.request.started → model.response.completed
tool.call.requested → tool.call.started → tool.call.completed (endTurn)
step.completed
run.completed (stepCount 1, endedBy)
```

The [conversation](./glossary.md#conversation) stream gets the user's message, the assistant node that asked for the
call, the `tool` node, and then the answer. The answer [flushes](./glossary.md#flush) to disk at once, like any
message the user will see.

The step that ran the tools is the last step. So `stepCount` counts only steps that
called a model, and `maxSteps` never meets a step the run did not take. A run that ends
this way on the last step `maxSteps` allows completes. The cap fails a run only when it
asks for one more step.

`requireToolCall` has nothing to check. A step can only reach its tools by calling one,
so a step that ends the turn has already made the call the setting asked for.

## Several calls in one step

The model may ask for several calls at once. Every call still runs, in the order the
model asked, because each one needs a result in the transcript a later turn sends. The
first call whose result offers `endTurn` supplies the answer. A later call's offer is
recorded on its own `tool.call.completed` and goes unused. `run.completed.endedBy` says
which call won.

We picked first-wins because the model's own order is the one fact every reader of the
log agrees on. Joining the texts would put words in the answer that no single result
chose.

A call that fails, or one the framework denies, cannot end the turn. Only a result can.
It may still be an `isError` result, because a refusal can deserve a fixed answer too.

## A client-side call

A client-side tool suspends the run until `resumeTurn` brings the client's answer. The
result passed to `resumeTurn` is a `ToolResult`, so it can carry `endTurn` the same way.
When a call earlier in the paused step already offered an answer, that call wins, as it
does in a run that never suspends. `resumeTurn` reads that offer off the [log](./glossary.md#log),
because the process that ran the earlier call may be gone. The `TurnSucceeded` it returns
carries the paused step's response, rebuilt from `model.response.completed` and the
assistant node that asked for the call.

The HTTP host's tool-result route still takes only `content` and `isError`. A client
that wants to end a turn this way needs a host that calls `resumeTurn` itself.

## Checking an ending

A [guardrail](./glossary.md#guardrail) judges the model's replies, and by default it leaves an ending
alone, because the tool's own code wrote that text. A tool can still pass on text from a
source the host does not control, such as a web page's summary. A guardrail that sets
`checksEndTurn: true` is asked about every ending too:

- It gets `subject: 'ending'` and `fromToolCall` on its input, and the path holds every
  tool result of the step. `covers` is not asked, because an ending is not a model step.
- An allow ends the turn with the text. A replace or an edit ends it with the host's
  text. The checks run as a chain, as they do on a reply.
- A verdict that leaves no text drops the ending. So does a `retry`, and its note goes
  in the next request. Either way the model writes the answer on a step of its own.
  After a retry, the check that asked judges that answer. After an empty text, `covers`
  decides, as on any step.
- A dropped ending needs a step left under `maxSteps`. On the last step the run allows,
  a retry applies its fallback, and an empty text fails the run with `max-steps`.
- A check that throws fails the run with `guardrail-failed`, and no answer is written.

While any guardrail checks endings, `tool.call.completed` carries the offered text tagged
`internal`, so a client never reads it before the checks pass. The answer the user reads
is the assistant message. Each check writes `guardrail.evaluated` with `subject: ending`
and the call's id. `resumeTurn` checks an ending a client's result offers the same way
([Checking a reply](./checking-a-reply.md#a-tools-ending)).

## Who wrote the answer

A reader can tell a host-written answer from a model's in three places. The [node](./glossary.md#node) carries
`fromToolCall`. Its `message.appended` envelope says `initiator: system`, where a
model's answer says `model`. And the run has one `model.response.completed` fewer than
its assistant nodes would suggest.

`fromToolCall` is its own field. We did not reuse `toolCallId`, because `toolCallId`
marks a node as the result that pairs with a call. The [assembly policy](./glossary.md#assembly-policy) reads it that
way, and an assistant node carrying it would count as that call's result.

The answer's text is tagged `model-output`, though no model wrote it, on the node and,
unless a guardrail checks endings, on `tool.call.completed`. A [tag](./glossary.md#tag) says what
content is for, and this is the answer the user reads, so it reaches the same readers a
model's answer would. A client that hides `tool-io` still shows it.

## What readers see

A client sees an assistant message arrive with no [deltas](./glossary.md#delta) before it, and no
`model.response.completed` after it. Nothing in the fold needs to change, because the
fold builds the tree from `message.appended` alone. The `tool-ends-turn` protocol fixture
records this turn as a client receives it
([`client-protocol.md`](./client-protocol.md#the-fixtures)).

The metrics [projection](./glossary.md#projection) counts model calls from the request and response [events](./glossary.md#event), so a run
that ended this way shows one call where a two-step run would show two. Its run row
carries `endedBy`. The eval fold puts `endedBy` on the run summary for a scorer that
wants to count fixed answers, and the audit projection keeps a reference to the offered
text on the tool call's record.

[`how-a-turn-runs.md`](./how-a-turn-runs.md) walks through the ordinary turn this page
departs from, and [`evals.md`](./evals.md) covers the replay that reads
`endTurn` back.
