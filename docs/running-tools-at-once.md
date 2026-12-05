# Running tool calls at the same time

<!-- covers: packages/run/src/loop.ts packages/tools/src/declaration.ts packages/run/src/policy.ts -->

A model often asks for several calls in one [step](./glossary.md#step), such as a forecast for
three cities. By default the loop runs them one at a time, in the order the model asked, so
the step takes as long as the calls added up. A read-only tool that sets `concurrent: true`
lets its calls run at the same time instead. The step then takes about as long as its
slowest call.

The setting is on each tool, because a tool that only reads can still be unsafe to
overlap. One that calls a service with a tight rate limit, or shares one connection, should
run alone. Only a tool with `effectful: false` may set it. An effectful call always runs
alone, because its intent record must reach the disk before it runs.

Calls in a row whose tools all set `concurrent` form a batch. The agent's
`toolConcurrency`, 4 by default, caps how many of a batch run at once. A batch changes two
things a handler and a client see:

- Every handler in a batch reads the conversation from before the batch, so it does not
  see the results of the calls beside it.
- The results reach the conversation in the model's order, once the whole batch has
  finished. A fast call's result waits for the slowest call.

The [log](./glossary.md#log) marks each call that ran in a batch, and the dev tools draw the
calls side by side. A replay runs every call alone.

## Declaring one

<!-- docs-check setup
import { defineAgent, tool } from '@rrharvey/whorl-agent'
declare function readForecast(city: unknown): Promise<string>
-->

```ts
const forecast = tool({
  name: 'get_forecast',
  description: 'The forecast for a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  concurrent: true,
  run: async ({ city }) => readForecast(city),
})

const weather = defineAgent({
  model: 'big-model',
  systemPrompt: 'Answer questions about the weather.',
  tools: [forecast],
  toolConcurrency: 3,
})
```

A tool written as a plain declaration sets `concurrent: true` beside `effectful: false`.
`parseToolDeclaration` refuses the field on an effectful tool or a client-side one.
`toolConcurrency` must be a whole number of at least 1. Set it to `1` to run every call
alone, whatever the tools declare. `runTurn` and the other run functions read it from
`assembly`, beside `maxSteps`.

## Which calls run together

The loop walks the step's calls in the model's order. A call joins the batch being built
when its tool is read-only, sets `concurrent`, runs on the server and has a handler. Any
other call runs alone, and it ends the batch before it:

- A call to a tool without `concurrent`.
- An effectful call.
- A client-side call, which pauses the run.
- A call the framework denies, such as one to an unknown tool or one with arguments that
  are not a JSON object.

A batch of one is a call that runs alone. So a step that asks for a forecast, saves a note
and asks for another forecast runs three calls one after another.

A run with a fulfiller, such as a [replay](./glossary.md#replay), batches nothing, because
it answers from a record and has little time to save.

## What a handler sees

A handler that runs alone reads the [path](./glossary.md#path) when it starts, so it sees
the results of the calls before it in the step. A handler in a batch reads the path from
before the batch. It ends at the assistant message that asked for the calls.

A tool that needs another tool's result in the same step should not set `concurrent`. The
model can still ask for both calls in one step, and they then run one after the other.

A handler that throws fails only its own call. The other calls of the batch keep their
results.

## What the log holds

The events of a batch come in this order:

1. Every call's `tool.call.requested`, in the model's order.
2. Each call's `tool.call.started`, written when the call gets a place. Its `batch` field
   lists every call of the batch and the `concurrency` limit. A call that waited for a
   place is stamped when its handler began.
3. Every call's `tool.call.completed` or `tool.call.failed`, in the model's order, once
   every handler has finished.

Then each call's `tool` node goes onto the conversation, followed by the slot writes its
result carried, call by call in the same order. The first call in the model's order whose result offers to end the turn wins, even
if a later call finished first. If an append fails, the run fails with every outcome
already written, so no call of the batch is left open.

A crash in the middle of a batch can leave several calls started and unfinished.
`reconcile` labels each one `re-execute`, as it labels any read-only call, and runs
nothing. [Surviving a crash](./surviving-a-crash.md) covers the labels.

## In the dev tools

- The run trace draws a batch's bars side by side, with a bracket down the left of their
  names. The first row says how many ran together.
- A batched call's panel shows `batch` in its strip, such as `2 of 3`, and the Timing tab
  lists the calls it ran beside.
- The run report times a batched call from its own `tool.call.started`, because its
  outcome is written after the whole batch. `signals.toolBatches` counts the batches and
  their calls, the time they took, and the time they saved over running one by one. The
  dev tools show the batch on each call, and the saving only in the report's JSON.
- A host record that names no tool call, or a run beneath, is placed by the time it
  started. Inside a batch several calls hold that time, so the report leaves it in
  `loose`. A record that names its `toolCallId` goes under its call.

[Record 0048](./decisions/0048-tools-run-at-once-only-when-they-opt-in.md) explains why
each tool opts in.

## Open issues

- [#182](https://github.com/rrharvey/whorl/issues/182): batching calls under a replay
  fulfiller.
