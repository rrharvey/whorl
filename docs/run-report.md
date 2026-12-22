# The run report

<!-- covers: packages/devtools/src/report.ts packages/devtools/ui/src/run-report.ts -->

The [run report](./glossary.md#run-report) answers two questions about one [turn](./glossary.md#turn): how long it took, and what it cost
in full. The dev tools server builds it, and `GET /runs/:id/report` and
`whorl runs report` print the same object. The [conversation](./glossary.md#conversation) report adds a whole
conversation up from the same reports. The web UI draws both from the conversation's
timeline.

The report joins three sources. The [run](./glossary.md#run)'s own stream says when each [step](./glossary.md#step), model call,
reply check and tool call started and ended. The metrics rows say what each model call
cost under the [price sheet](./glossary.md#price-sheet). The [host](./glossary.md#host)'s records say what each tool spent on outside calls,
such as a paid search or a small model. The report puts all three into
one tree. A run that the run started, such as a [compaction](./glossary.md#compaction), sits inside the step it ran
in.

Two rules shape the numbers. Cost adds up the tree, so a run's total holds its own model
calls, its [host records](./glossary.md#host-record), and every run beneath it. Time nests, so a host record's time
sits inside its tool call and is never added a second time. The time split gives each
millisecond of the run to the innermost thing that held it. Its seven buckets add up
exactly to the run's elapsed time.

The report never guesses. A total that left something out says so, by count, and marks
itself as a floor. A dollar amount a host stated joins a total only when the price sheet
is in dollars.

## What the report holds

`runReport(driver, scope, runId, options)` answers with three fields:

- `report`, the `RunReport` itself.
- `hostRecords`, which says whether the host's records were read. It is `none` with no
  provider, `read` with a count, or `failed` with the provider's message. A reader checks it
  before trusting `complete`, because a report built without records can still read as
  complete.
- `priceSheet`, the version and currency of the sheet the figures came from. It is absent
  when the server was given no sheet.

A `RunReport` carries the run's span, its `cost`, its token counts, its `time` split, a
set of `signals`, a `breakdown`, its `steps` and a `loose` list. Each step holds its
children in the order they ran:

| Node              | What it covers                                                                        |
| ----------------- | ------------------------------------------------------------------------------------- |
| `before-request`  | Hooks, slot resolvers, step settings and assembly, up to the request going out        |
| `model-call`      | The request to the closing response, with usage, cost, rates, retries and first token |
| `guardrail`       | A reply or ending check, timed by its `durationMs`, with what became of a retry       |
| `tool-call`       | The call's window, its outcome, who answered it, its batch, and its own cost rollup   |
| `host-record`     | One outside call the host recorded, with its priced cost                              |
| `sub-run`         | A whole `RunReport` for a run beneath this one                                        |
| `cancelled-spend` | What a cancelled run had spent on the request it interrupted                          |

The `loose` list holds what fits no step: a host record that names neither a tool call
nor a step window that holds it, a run beneath that started outside every window, and a
cancelled run's partial spend.

## How cost adds up

Every run and every tool call carries a `CostRollup`. Its `parts` add up to
`total.amount`:

- `modelCalls`, the run's own model calls, priced by the metrics [projection](./glossary.md#projection).
- `hostRecords`, the host records the price sheet priced. `priceHostRecord` in
  [`metrics.md`](./metrics.md) decides how a record is priced.
- `hostStated`, the amounts the host stated in `costUsd`, when the sheet is in dollars.
- `subRuns`, the totals of the runs directly beneath.

The report builds each rollup from flat lists. A run beneath a tool call shows inside
that call, and its cost counts once, in the parent run's `subRuns`.

A rollup also counts its gaps over itself and everything beneath it: model calls the
sheet could not price, model calls whose process died before usage arrived, and host
records by how they were costed. A stated amount in another currency goes in `apart` and
never joins the total. `complete` is false when any gap is above zero. The total is then
a floor, the least the turn could have cost.

With no price sheet there is no total. Model calls read as unpriced, and stated dollar
amounts go in `apart`, so the report still shows what the host stated.

## How time is split

`time.elapsedMs` runs from the run's first [event](./glossary.md#event) to its last. The report cuts that window
at every start and end it knows, and gives each piece to the innermost span that held it.
A run beneath wins over the tool call it ran in. Where two spans at one level overlap, a
fixed order picks one: the reply check, the model call, the tool call, the wait on a
client, then the time before the request. The fixed order keeps the sum exact.

| Bucket          | What lands in it                                              |
| --------------- | ------------------------------------------------------------- |
| `beforeRequest` | Hooks, resolvers, step settings and assembly                  |
| `modelCalls`    | Request to response, with the planned retry wait shown beside |
| `guardrail`     | The reply check                                               |
| `tools`         | Handlers the host ran                                         |
| `clientWait`    | Paused for a client's answer or a person's approval           |
| `subRuns`       | Runs beneath this one                                         |
| `other`         | Event writes and anything no span covered                     |

`activeMs` is the elapsed time less `clientWait`, because a paused run is not a
slow agent. A wait for [approval](./approving-tool-calls.md) runs from `run.paused` to the
run's next event, and the call's own time starts once it is approved. A call that never
started takes no time in `tools`. Calls that ran at the same time count once in `tools`, for the time any of
them held. A batched call's window runs from its own `tool.call.started` for its
`durationMs`, because its outcome is written after the whole batch. A tool call's `outsideMs` is the time its own records cover, and `ownMs` is
the rest of the call less any run beneath it.

## Where records and runs beneath go

A host record goes under the tool call it names. A record with no tool call goes under
the innermost node of its `stepIndex` whose window holds its start, such as the reply
check that made it. Anything else goes in `loose`. Calls that ran at the same time share
their windows, so a record with no tool call, or a run beneath, that started inside a
batch goes in `loose` too. A record that carries a cost and
overlaps a run beneath is flagged `overlapsSubRun`, because whorl already counts that
run's model calls.

A compaction run goes under the step whose `context.compacted` names it. Any other run
beneath goes under the tool call or before-request node whose window holds its first
event.

## Signals and breakdown

`signals` counts over the run's own events: steps, time to the first token, the
cache-read share of request tokens, request size step by step, stop reasons, missed tool
calls, retries, tool errors, failures, denials and expiries, calls no handler ran, reply
check verdicts, reply check retries and fallbacks (`guardrailRetries`), assembly [deviations](./glossary.md#deviation), compactions, output speed, and the slowest model or
tool call. A wait on a client is never the slowest tool call. `toolBatches` appears when
calls ran at the same time. It counts the batches and their calls, their `wallMs`, and
`savedMs`, the calls' own times added up less `wallMs`.

`breakdown` adds up the run and every run beneath it by model, by tool, and by the kind
of host record. A model row says whether whorl or the host made the call.

## The whole conversation

`conversationReport(driver, scope, options)` adds a conversation up. It reads every run,
asks the host for their records once, and builds the report of each run that no other
run started. These are the root runs. Every other run sits inside its parent's report, so
adding the root runs counts every run once.
`GET /conversations/:id/report` and `whorl conversations report <conversationId>` answer
with the same object, and the conversation's timeline carries it as `report`.

The answer holds these fields:

- `runs`: one row for each root run, in the order the runs started. A row has the run's
  id, number, outcome, span, cost, and elapsed and active time.
- `wallMs`: the conversation's first event to its last, on every [stream](./glossary.md#stream). It includes the
  time between runs, such as a person typing.
- `runMs`: each row's elapsed time, added up.
- `activeMs`: each row's active time, added up. A run's active time is its elapsed time
  less the wait on a client.
- `cost`: every row's cost added up. The total is a floor when any row's is.
- `breakdown`: every row's breakdown, merged by model, by tool and by kind of host record.
- `hostRecords` and `priceSheet`, as in the run report.

A row's number is the timeline's, so "run 3" names the same run in the chat and in the
report. Each part of the conversation's cost adds up the same part of every row, so the
total still shows where the money went. The tool rows can add up to more than the total,
because a tool call's amount holds every run it started, and that run's own tool calls
have rows too.

## Reading it from the shell

`whorl runs report <runId> --conversation <id>` prints the answer. `--config <path>`
reads the same file `whorl-dev --config` reads, and the CLI takes its price sheet, its
host records provider and its `db` from it. `--db` wins over the config's `db`. Without `--config` the report still prints, unpriced and without records.
`whorl conversations report <conversationId>` prints the conversation report and takes
the same flags.

## Reading it in the web UI

`GET /conversations/:id/events` answers with the conversation's timeline. The timeline
carries `reports`, one report for each run that no other run started, and `hostRecords`,
which says whether the host's records were read. A run beneath another sits inside its
parent's report. So the screen draws every run line and every row of the inspector from
one request, and makes no request per run.

The server builds these reports with the same function as `GET /runs/:id/report`, from
the streams the timeline already reads, because the screen already asks for the timeline
every time the conversation grows. The timeline also carries `report`, the conversation
report, which the page header and the inspector's conversation row show. A host records provider
that throws does not fail the timeline. The reports then hold no records, and the header
says so.

## Open issues

- Time for each [hook](./glossary.md#hook) and [resolver](./glossary.md#resolver) ([#83](https://github.com/rrharvey/whorl/issues/83))
- A run id for [slot](./glossary.md#slot) resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
- Time to first token of the last attempt ([#85](https://github.com/rrharvey/whorl/issues/85))
- The tool call that started a run beneath ([#86](https://github.com/rrharvey/whorl/issues/86))
- Two runs side by side ([#87](https://github.com/rrharvey/whorl/issues/87))
