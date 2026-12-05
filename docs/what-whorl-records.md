# What Whorl records

Whorl stores what the harness observes, and nothing a tool or host has to hand it. The
turn loop sees the messages, the context it assembled for each [step](./glossary.md#step), its own model calls,
and each tool call from the outside: the arguments, the result the model read, the
outcome and how long the call took. All of that goes in the [log](./glossary.md#log). What a tool does inside
its handler is out of the loop's sight. A call to a paid search service, the options a
tool weighed, or a model call a background job makes are facts only the [host](./glossary.md#host) could see,
so the host stores them.

A tool handler receives the ids that tie its work to the log: `runId`, `toolCallId`,
`scope`, `principal` and `idempotencyKey`. A host keeps its own table of outside calls
keyed by them, and a report on one [turn](./glossary.md#turn) reads the [run](./glossary.md#run)'s [events](./glossary.md#event) from Whorl and the rows
with the same run id from that table. Whorl's erasure removes a [conversation](./glossary.md#conversation)'s streams
and [blobs](./glossary.md#blob) and cannot reach a host's table, so a host that deletes a conversation deletes
its own rows too.

A spend cap is host policy. The metrics [projection](./glossary.md#projection) reports what Whorl's own steps cost.
The host adds what its own records say the tools spent, prices those calls with
`priceUsage` and `priceSpend` from `whorl-metrics` against the same [price sheet](./glossary.md#price-sheet), and
decides. An [experiment](./glossary.md#experiment)'s ceiling in `whorl-eval` counts harness spend, and asks the host
for the rest before each trial.

## What goes in the log, and what goes in the host's store

The turn loop observes these, and the log holds them:

- The messages and branches of each conversation.
- The context it assembled for each step. A [slot](./glossary.md#slot)'s `value` member is recorded in full. A
  `ref` member is recorded as its reference, its version id and a hash of the text its
  [resolver](./glossary.md#resolver) produced, and the text itself is left out.
- Its own model calls, with the request record, usage, latency, retries and failures. A
  [compaction](./glossary.md#compaction) is one of these, because it is Whorl's own model call on the conversation.
- Each tool call's arguments, the result handed back to the model, its outcome, and how
  long it took.
- Each [guardrail](./glossary.md#guardrail) check's verdict, the ids of what it was given, and how long it took.
- The ids that tie these together: [tenant](./glossary.md#tenant), conversation, run, step, tool call, trace and
  [principal](./glossary.md#principal).

Only a tool or the host observes these, so the host stores them:

- Every call a tool makes to an outside service, such as a model, a search engine or an
  embedding API, with its bodies, usage, cost and timing.
- Why a tool answered as it did, such as the options it weighed and the ones it dropped.
- Timings inside a tool, beyond the end-to-end time Whorl already records.
- Every model call the host makes outside a turn, such as a background job.
- Every model call a guardrail's check makes. The check is host code, so the host keys
  its record by the `runId` and `stepId` the check receives.
- Every version of the content a slot's `ref` member names. The log holds only a hash of
  the text, so the host's copy of that version is the only one. A host that overwrites or
  deletes it cannot rebuild any step that read it.

Whorl has no way for a host to hand these facts over, because each would be a fact the
harness never saw, and the host's store already keeps such facts under its own retention
and erasure rules. [Record 0040](./decisions/0040-the-host-records-what-a-tool-spends.md)
covers the choice.

A host with no store of its own can use the recorder in `whorl-metrics`. The rule above
still holds, because the recorder writes nothing to the log. Its rows go in a table
beside the log, which the host owns and erases the way it would its own table. A tool
wraps each outside call in `recorder.record`, and the [run report](./glossary.md#run-report) nests the row under the
tool call. [`host-records.md`](./host-records.md) covers it.

## The ids are the join keys

A handler receives these with every call, in its `ToolContext`
([`hosting.md`](./hosting.md#what-a-tool-handler-is-told)):

| Field            | What it joins to                                                      |
| ---------------- | --------------------------------------------------------------------- |
| `runId`          | The run, and every step and model call in it                          |
| `toolCallId`     | The call's `tool.call.*` events, including the result the model read  |
| `scope`          | The tenant and conversation, which is also the unit of deletion       |
| `principal`      | The host's stand-in id for whoever the run acts for                   |
| `idempotencyKey` | The call's intent record, which stays the same if the call is retried |

A host keeps its own table keyed by these. Take a weather tool that calls a paid forecast
service. Before the call, the handler writes a row to the host's own table of outside calls. The row
holds the run id, the tool call id, the tenant id, the conversation id, the provider and
the request. When the call returns, it fills in the response, the usage and the cost. A report
on one turn reads the run's events from Whorl and the rows with the same run id from
the host's table. A call made outside any turn goes in the same table with the run and
tool call columns empty.

**Erasure reaches only what Whorl holds.** Destroying a conversation removes its [streams](./glossary.md#stream)
and blobs ([`deleting-a-conversation.md`](./deleting-a-conversation.md)), and it cannot
reach a host's table. A host that deletes a conversation deletes its own rows for that
conversation too.

## A spend cap is host policy

Who pays, how much, over what window, and what an unpriced call counts as are product
decisions, so the host enforces a cap. The metrics projection reports what Whorl's own
steps cost ([`metrics.md`](./metrics.md)). The host adds what its own records say the
tools spent, and decides. `priceUsage` and `priceSpend` from `whorl-metrics` price the
host's calls against the same price sheet, so both halves share one currency.

A host checks its cap before a turn starts, in its own code in front of the message
route. Whorl does not stop a turn between steps. A turn's own spend is bounded by its step
limit, and a tool bounds its own outside calls.

An experiment's ceiling in `whorl-eval` follows the same split. The runner reads harness
spend from the metrics projection. Before each trial it hands that total to the host's
`beforeTrial` [hook](./glossary.md#hook), and the host adds its own records and says whether to go on
([`evals.md`](./evals.md#the-spend-ceiling)).
