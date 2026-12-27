# Running tool calls at the same time

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/tools/declaration.ts packages/whorl/src/run/policy.ts -->

Ask an agent about the weather in three cities and the model will often ask for three forecasts at
once. By default Whorl gets them one after another. If each takes two seconds, the user waits six.
Set `concurrent: true` on the tool, and they run together and take about two.

It is off by default because not every tool is safe to run twice at once. One that shares a
connection, or calls a service that limits how often you can ask, should take turns.

## Turn it on

<!-- docs-check setup
import { defineAgent, tool } from '@rharvey/whorl'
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

At most four calls run together. Change that with `toolConcurrency` on the agent. Set it to 1 to
turn this off everywhere.

A tool that changes something, marked `effectful`, can never use `concurrent`. Whorl saves a record
before each such call, so that a crash can't hide what was tried.

## Which calls run together

Whorl goes through the calls in the order the model asked. Calls in a row to `concurrent` tools run
together, and any other call runs alone. So two forecasts with a "save note" between them run as
three separate calls.

A tool that waits for [approval](./approving-tool-calls.md), or that
[runs in the browser](./client-side-tools.md), always runs alone.

## What a handler sees

Calls that run together don't see each other's results. Each one sees the conversation as it was
before any of them started. If a tool needs another tool's result, don't set `concurrent` on it.

The model gets all the results at the same time, in the order it asked for them, once the slowest is
done. If one call fails, the others still count.

## In the dev tools

The [inspector](./devtools-inspector.md) draws the bars side by side. Open a call's **call details**
to see which calls it ran with. In an [eval](./evals.md), calls always run one at a time.

The reasons are in [record 0048](./decisions/0048-tools-run-at-once-only-when-they-opt-in.md).
