# The run report

The run report answers two questions about one turn: how long it took, and what it cost
in full. The dev tools server builds it, and `GET /runs/:id/report` and
`whorl runs report` print the same object. The web UI draws it too, because the
conversation's timeline carries the report of every run.

The report joins three sources. The run's own stream says when each step, model call,
reply check and tool call started and ended. The metrics rows say what each model call
cost under the price sheet. The host's records say what each tool spent on outside calls,
such as a paid search or a small model the tool called. The report puts all three into
one tree. A run that the run started, such as a compaction, sits inside the step it ran
in.

Two rules shape the numbers. Cost adds up the tree, so a run's total holds its own model
calls, its host records, and every run beneath it. Time nests, so a host record's time
sits inside its tool call and is never added a second time. The time split gives each
millisecond of the run to the innermost thing that held it. Its seven buckets add up
exactly to the run's elapsed time.

The report never guesses. A total that left something out says so, by count, and marks
itself as a floor. A dollar amount a host stated joins a total only when the price sheet
is in dollars. The report never adds two currencies together.

## What the report holds

`runReport(driver, scope, runId, options)` answers with three fields:

- `report`, the `RunReport` itself.
- `hostRecords`, which says whether the host's records were read. It is `none` with no
  provider, `read` with a count, or `failed` with the provider's message. A missing figure
  then never looks like a zero. A reader checks it before trusting `complete`, because a
  report built without records can still read as complete.
- `priceSheet`, the version and currency of the sheet the figures came from. It is absent
  when the server was given no sheet.

A `RunReport` carries the run's span, its `cost`, its token counts, its `time` split, a
set of `signals`, a `breakdown`, its `steps` and a `loose` list. Each step holds its
children in the order they ran:

| Node              | What it covers                                                                        |
| ----------------- | ------------------------------------------------------------------------------------- |
| `before-request`  | Hooks, slot resolvers, step settings and assembly, up to the request going out        |
| `model-call`      | The request to the closing response, with usage, cost, rates, retries and first token |
| `guardrail`       | The host's reply check, timed by the `durationMs` its event states                    |
| `tool-call`       | The call's window, its outcome, who answered it, and its own cost rollup              |
| `host-record`     | One outside call the host recorded, with its priced cost                              |
| `sub-run`         | A whole `RunReport` for a run beneath this one                                        |
| `cancelled-spend` | What a cancelled run had spent on the request it interrupted                          |

The `loose` list holds what fits no step: a host record that names neither a tool call
nor a step window that holds it, a run beneath that started outside every window, and a
cancelled run's partial spend.

## How cost adds up

Every run and every tool call carries a `CostRollup`. Its `parts` add up to
`total.amount`:

- `modelCalls`, the run's own model calls, priced by the metrics projection.
- `hostRecords`, the host records the price sheet priced. `priceHostRecord` in
  [`metrics.md`](./metrics.md) decides how a record is priced.
- `hostStated`, the amounts the host stated in `costUsd`, when the sheet is in dollars.
- `subRuns`, the totals of the runs directly beneath.

The report builds each rollup from flat lists. A run beneath a tool call shows inside
that call, and its cost counts once, in the parent run's `subRuns`. We chose this because
summing the tree node by node would count that run twice, once through the tool call and
once through the run.

A rollup also counts its gaps over itself and everything beneath it: model calls the
sheet could not price, model calls whose process died before usage arrived, and host
records by how they were costed. A stated amount in another currency goes in `apart` and
never joins the total. `complete` is false when any gap is above zero. The total is then
a floor, the least the turn could have cost.

With no price sheet there is no total. Model calls read as unpriced, and stated dollar
amounts go in `apart`, so the report still shows what the host stated.

## How time is split

`time.elapsedMs` runs from the run's first event to its last. The report cuts that window
at every start and end it knows, and gives each piece to the innermost span that held it.
A run beneath wins over the tool call it ran in. Where two spans at one level overlap, a
fixed order picks one: the reply check, the model call, the tool call, the wait on a
client, then the time before the request. A tool call's window is its closing event less
its stated duration, so it can begin a moment before the step's previous span ended. The
fixed order keeps the sum exact.

| Bucket          | What lands in it                                              |
| --------------- | ------------------------------------------------------------- |
| `beforeRequest` | Hooks, resolvers, step settings and assembly                  |
| `modelCalls`    | Request to response, with the planned retry wait shown beside |
| `guardrail`     | The reply check                                               |
| `tools`         | Handlers the host ran                                         |
| `clientWait`    | A call a client answered, or one that expired waiting         |
| `subRuns`       | Runs beneath this one                                         |
| `other`         | Event writes and anything no span covered                     |

`activeMs` is the elapsed time less the wait on a client, because a paused run is not a
slow agent. A bucket's `hostRecordMs` is the part of it a host record covered. A tool
call's `outsideMs` is the time its own records cover, with overlaps counted once, and
`ownMs` is the rest of the call less any run beneath it. An open span has no end and is
never timed against the wall clock.

## Where records and runs beneath go

A host record goes under the tool call it names. A record with no tool call goes under
the innermost node of its `stepIndex` whose window holds its start, such as the reply
check that made it. Anything else goes in `loose`. A record that carries a cost and
overlaps a run beneath is flagged `overlapsSubRun`, because whorl already counts that
run's model calls.

A compaction run goes under the step whose `context.compacted` names it. Any other run
beneath goes under the tool call or before-request node whose window holds its first
event.

## Signals and breakdown

`signals` counts over the run's own events: steps, time to the first token, the
cache-read share of request tokens, request size step by step, stop reasons, missed tool
calls, retries, tool errors, failures, denials and expiries, calls no handler ran, reply
check verdicts, assembly deviations, compactions, output speed, and the slowest model or
tool call. A wait on a client is never the slowest tool call.

`breakdown` adds up the run and every run beneath it by model, by tool, and by the kind
of host record. A model row says whether whorl or the host made the call.

## Reading it from the shell

`whorl runs report <runId> --conversation <id>` prints the answer. `--config <path>`
reads the same file `whorl-dev --config` reads, and the CLI takes its price sheet, its
host records provider and its `db` from it. The config's `db` resolves against the
config file's own directory, and `--db` wins over it. The config's `hostOptions` stay
unused, so `verify` and `replay` still need a bin that passes a host. A bin that embeds
`runCli` and passes its own options keeps them, and the config fills only what is
missing. Without `--config` the report still prints, unpriced and without records.

## Reading it in the web UI

`GET /conversations/:id/events` answers with the conversation's timeline. The timeline
carries `reports`, one report for each run that no other run started, and `hostRecords`,
which says whether the host's records were read. A run beneath another sits inside its
parent's report. So the screen draws every run line, trace, tool panel and run panel from
one request, and makes no request per run.

The server builds these reports with the same function as `GET /runs/:id/report`, from the
streams the timeline already reads. A test checks that the two answer with the same report
for the same run. We put the reports on the timeline because the screen already asks for
it every time the conversation grows. A second route would have meant a second request on
every change.

The header adds up only the root reports, because each one already holds the runs beneath
it. A host records provider that throws does not fail the timeline. The reports then hold
no records, and the header shows a badge that says the records were not read.
