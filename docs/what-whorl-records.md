# What Whorl records

<!-- covers: packages/whorl/src/tools/** packages/whorl/src/metrics/price.ts packages/whorl/src/metrics/host-recorder.ts packages/whorl/src/conversation/destroy.ts -->

Use this page to find out which facts about a [turn](./glossary.md#turn) Whorl keeps for you, and which ones
your [host](./glossary.md#host) has to keep. Whorl's [log](./glossary.md#log) holds what the turn loop sees or acts on: the
messages, the context of each [step](./glossary.md#step), its own model calls, each tool call's arguments and
result, approval decisions, and every change to a [slot](./glossary.md#slot).

Whorl cannot see inside a tool's handler. A call to a paid search service, the options a
tool weighed, or a model call a background job makes are facts only the host sees, so
the host stores them. It has two ways to do that:

- **Use the recorder Whorl ships.** A handler wraps an outside call in
  `recorder.record`, and `createHostRecorder` keeps its time, outcome and cost in a
  table beside the log.
- **Keep a table of its own.** Every handler receives a `runId` and a `toolCallId`, and
  the host stores them with each row.

Either way, the [run report](./glossary.md#run-report) can show each outside call under the tool call that made
it, next to what Whorl recorded itself.

The split leaves the host two jobs. When it deletes a [conversation](./glossary.md#conversation), it passes Whorl an
eraser for its own rows, because Whorl does not know that table exists. When it wants a
spend cap, it adds what its records say the tools spent to what Whorl's metrics report,
and decides whether the next turn may start.

## What goes in the log, and what goes in the host's store

The log holds these:

- The messages and branches of each conversation.
- The context it assembled for each step. A slot's `value` member is recorded in full. A
  `ref` member is recorded as its reference, its version id and a hash of the text its
  [resolver](./glossary.md#resolver) produced, and the text itself is left out.
- Its own model calls, with the request record, usage, latency, retries and failures. A
  [compaction](./glossary.md#compaction) is one of these, because it is Whorl's own model call on the conversation.
- Each tool call's arguments, the result handed back to the model, its outcome, and how
  long it took.
- Each approval decision on a tool call, and the principal who made it.
- Each change a [hook](./glossary.md#hook), a tool or the host makes to a slot, and each change the slot's
  rules refused, with the reason. The model reads slots, so the log needs every change
  to rebuild what a step saw.
- Each [guardrail](./glossary.md#guardrail) check's verdict, any reason codes it gave, the ids of what it was given, and how long it took.
- The ids that tie these together: [tenant](./glossary.md#tenant), conversation, [run](./glossary.md#run), step, tool call, trace and
  [principal](./glossary.md#principal).

Only a tool or the host observes these, so the host stores them:

- Every call a tool makes to an outside service, such as a model, a search engine or an
  embedding API, with its bodies, usage, cost and timing. A run that Whorl itself starts
  beneath a tool is different, because Whorl records that run's model calls.
- Why a tool answered as it did, such as the options it weighed and the ones it dropped.
- Timings inside a tool, beyond the end-to-end time Whorl already records.
- Every model call the host makes outside a turn, such as a background job.
- Every model call a guardrail's check makes. The check is host code, so the host keys
  its record by the `runId` and `stepId` the check receives.
- Every version of the content a slot's `ref` member names. The log holds only a hash of
  the text, so the host's copy of that version is the only one. A host that overwrites or
  deletes it cannot rebuild any step that read it.

The log has no event for these facts, because each would be a fact Whorl never saw, and
the host's store keeps them under its own retention and erasure rules.
[Record 0040](./decisions/0040-the-host-records-what-a-tool-spends.md) covers the choice.

## Recording outside calls with the recorder

Use the recorder when you want outside calls in the run report and have no table for
them yet. A weather tool that pays for each forecast wraps the paid call:

<!-- docs-check setup
declare const forecasts: { search(place: string): Promise<string> }
-->

```ts
import { createHostRecorder, tool } from '@rharvey/whorl'

const recorder = createHostRecorder()

const weather = tool({
  name: 'weather',
  description: 'Looks up the forecast for a place.',
  inputSchema: { type: 'object', properties: { place: { type: 'string' } } },
  run: (args, context) =>
    recorder.record(context, { kind: 'search', label: 'forecast search' }, async (item) => {
      const forecast = await forecasts.search(String(args.place))
      item.spend('forecast-query', 1)
      return forecast
    }),
})
```

The recorder takes the ids from `context`, times the call, notes whether it finished or
threw, and hands the forecast back. Its rows never go in the log. They stay in memory
until the recorder has a SQLite or Postgres store.
[`host-records.md`](./host-records.md) covers the stores, the ways to report a cost, and
how the report prices a row.

Every row needs a run id, so the recorder does not fit a call made outside any turn, such
as one in a background job. Keep those in a table of your own. A slot's resolver
receives no run id, so it cannot use the recorder either.

## The ids are the join keys

A handler receives these with every call, in its `ToolContext`
([`hosting.md`](./hosting.md#what-a-tool-handler-is-told)):

| Field            | What it joins to                                                      |
| ---------------- | --------------------------------------------------------------------- |
| `runId`          | The run, and every step and model call in it                          |
| `toolCallId`     | The call's `tool.call.*` events, including the result the model read  |
| `stepIndex`      | The step that asked for the call, counting from 0                     |
| `scope`          | The tenant and conversation, which is also the unit of deletion       |
| `principal`      | The host's stand-in id for whoever the run acts for                   |
| `idempotencyKey` | The call's intent record, which stays the same if the call is retried |

The context's `host` field joins to nothing, because Whorl never records it.

A host that keeps its own table keys it by these. Take a weather tool that calls a paid forecast
service. Before the call, the handler writes a row to the host's own table of outside calls. The row
holds the run id, the tool call id, the tenant id, the conversation id, the provider and
the request. When the call returns, it fills in the response, the usage and the cost. A report
on one turn reads the run's events from Whorl and the rows with the same run id from
the host's table. A call made outside any turn goes in the same table with the run and
tool call columns empty.

**Erasure needs the host's help.** Destroying a conversation removes its [streams](./glossary.md#stream) and
[blobs](./glossary.md#blob), and Whorl does not know what other tables the host keeps. The host passes an
eraser for each one in the `erasers` of `destroyMarkedConversation`, and Whorl calls them
once the streams are gone. A recorder's `erase` works as one. Rows with no eraser stay
until the host deletes them itself
([`deleting-a-conversation.md`](./deleting-a-conversation.md)).

## A spend cap is host policy

Who pays, how much, over what window, and what an unpriced call counts as are product
decisions, so the host enforces a cap. The metrics [projection](./glossary.md#projection) reports what Whorl's own
steps cost ([`metrics.md`](./metrics.md)). The host adds what its own records say the
tools spent, and decides. `priceUsage` and `priceSpend` from `@rharvey/whorl/metrics` price the
host's calls against the same [price sheet](./glossary.md#price-sheet), so both halves share one currency.

A host checks its cap before a turn starts, in its own code in front of the message
route. Whorl never stops a turn because of what it has spent. The agent's step limit bounds
how many model calls a turn makes, and `turnTimeoutMs` ends a turn that works too long
([`how-a-turn-runs.md`](./how-a-turn-runs.md#when-a-turn-runs-out-of-time)). A tool bounds
its own outside calls.

An [experiment](./glossary.md#experiment)'s ceiling in `@rharvey/whorl/eval` follows the same split. The runner reads harness
spend from the metrics projection. Before each trial it hands that total to the host's
`beforeTrial` function, and the host adds its own records and says whether to go on
([`evals.md`](./evals.md#the-spend-ceiling)).

## Open issues

- A run id for slot resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
