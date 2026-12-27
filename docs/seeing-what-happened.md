# Seeing what happened

<!-- covers: packages/devtools/src/** packages/whorl/src/metrics/** packages/whorl/src/diagnostics/** packages/whorl/src/audit/** -->

After a [turn](./glossary.md#turn) runs, you will want to know what the model saw, what it cost, how long it
took, and why it failed when it did. Whorl answers all of these from the same
[log](./glossary.md#log): the ordered record of every [event](./glossary.md#event) in a
[conversation](./glossary.md#conversation), stored in a database and never edited. This
page shows which tool answers which question, and how each one gets its answer from the
log.

Five readers do the work. Each one reads the log and keeps no facts of its own. Metrics
and audit are [projections](./glossary.md#projection): views built from the log, the way
a git working tree is a copy built from the commit history. You can delete a projection
and rebuild it from the log, and the log wins every disagreement.

- **Metrics** counts tokens, time and cost for every model call and tool call.
- **Audit** keeps a trail of what was done and on whose authority.
- **Diagnostics** sends traces and faults to a destination you choose, such as a file.
- **OpenTelemetry** sends each run to your tracing service, beside your other traces.
- **The dev tools** lay all of this out in a web UI, a JSON command line, and a function
  library that both of them call.

Two things make the answers trustworthy. Every reader computes from the same events, so
two screens cannot disagree about what a [run](./glossary.md#run) cost. And the dev tools
can rebuild the exact request any [step](./glossary.md#step) sent to the model, then compare its hash with the hash Whorl recorded when the
request went out.

This is page 5 of the [reading path](./start-here.md#the-reading-path), and the last.

## Where each answer comes from

```mermaid
flowchart LR
  log[(Event log)] --> metrics[Metrics rows]
  log --> audit[Audit trail]
  log --> diag[Diagnostics]
  log --> otel[OpenTelemetry]
  host[(Host's own records)] --> fns
  metrics --> fns[Dev tools functions]
  audit --> fns
  log --> fns
  fns --> ui[Web UI]
  fns --> cli[whorl CLI]
  fns --> http[HTTP routes]
  diag --> dest([Your log file])
  otel --> tracing([Your tracing service])
```

The [host](./glossary.md#host) is the program that runs Whorl. It keeps its own records of what its tools
spent on outside services, because Whorl never sees inside a tool.

## Which tool answers which question

The inspector is the column of the dev tools web UI that shows every run. The run report is one turn's
full cost and time. The sections after the table cover both.

| Question                             | Where to look                                              |
| ------------------------------------ | ---------------------------------------------------------- |
| What did the model see on this step? | A step's Request in the inspector, or `whorl runs request` |
| Does the record match what was sent? | `whorl runs verify`, or a step's Request in the inspector  |
| What did this turn cost, in full?    | The run report, or `whorl runs report`                     |
| Where did the time go?               | The run report's time split                                |
| How did it fit in the whole request? | Your tracing service, through OpenTelemetry                |
| What did a model call use?           | A step's Usage in the inspector                            |
| Why did a run fail?                  | The run's row in the inspector, or a diagnostics trace     |
| Is anything stuck?                   | `whorl health`                                             |
| Who did this?                        | The audit trail                                            |

## The dev tools

`whorl-dev` starts a web server and a web UI. While you develop, it is your agent's
client. You type in the browser, and the answer arrives on the same screen that shows
every event the turn wrote. Each run gets a line with its outcome, tokens, cost and time.
The terminal prints [a line for each step](./devtools.md#what-the-terminal-prints) as well,
so you can see a turn fail without opening the browser.

The inspector is the column beside the chat that shows every run as an outline. It shows
the record's own field names and values, with nothing summarized away. Each step opens
into five sections: Request, Response, Usage, Timing and Diff. The Request section
rebuilds the request from the log and says whether the rebuild matched the recorded hash.

The `whorl` command line prints the same answers as JSON, for scripts and coding agents.
Each output carries the ids the next command takes, and the exit code says whether the
answer is clean.

Looking at a conversation never writes to it. Sending a message, answering a waiting tool,
archiving and deleting do write, so use them only on conversations no other program is
running. Whorl lets one program at a time write to a conversation, so writing from the dev
tools makes a live application's next write there fail. Trying a change against a recorded
run goes through a [replay](./glossary.md#replay), which writes a new conversation and never touches the
old one.

[The dev tools](./devtools.md) and [the inspector](./devtools-inspector.md) cover the
screens and every command.

## The run report

The [run report](./glossary.md#run-report) answers two questions about one turn: how long it took, and what it cost
in full. It joins three sources into one tree:

- The run's own events say when each [step](./glossary.md#step), model call and tool call started and ended.
- The metrics rows say what each model call cost.
- The host's records say what each tool spent on outside calls.

Cost adds up the tree, so a run's total holds its model calls, its [host records](./glossary.md#host-record) and every
[sub-run](./glossary.md#sub-run) beneath it, such as a [compaction](./glossary.md#compaction). Time nests, so a host record's time sits inside
its tool call and is never counted twice. The report never guesses. A total that left
something out says how many things it left out, and marks itself as a minimum.

[The run report](./run-report.md) covers the fields, and
[recording a tool's outside calls](./host-records.md) covers the host's side.

## Metrics and cost

Events record token counts, never dollars. The metrics projection multiplies the tokens
through a [price sheet](./glossary.md#price-sheet) the host supplies, and it stamps the sheet's version on every row.
With no price sheet, every cost reads `unpriced` with a reason. Prices change and events
never do, so keeping dollars out of the log means a corrected sheet can reprice old runs.
[Metrics and cost](./metrics.md) covers the rows and the price sheet.

## Diagnostics

Diagnostics sends three kinds of record to a destination you choose: traces of runs, the
streamed text of a reply, and faults. A fault is a failure that is not a fact about any
conversation, so the log cannot hold it. A write rejected because a newer writer took
over is one.

Three rules keep it safe to turn on. It never slows a run, because nothing waits on it.
It keeps nothing, so it never holds up a deletion. It never sends content, only each
part's type, size, hash and tags, because the destination is often another company's
service. A failure goes out as its code, and its message only when you ask, because a
message can quote a reply. [Diagnostics](./diagnostics.md) covers setup and sampling.

## OpenTelemetry

If your application already sends traces to a tracing service, a separate package,
`@rharvey/whorl-opentelemetry`, adds each run to them. A run becomes one trace with a span,
a timed piece of work, for every model call and tool call. A run started by a traced web
request joins that request's trace. No message or prompt is ever sent, and a tool's
arguments and results go only when you ask. [OpenTelemetry](./opentelemetry.md) covers setup
and what each span holds.

## Audit

The audit projection keeps a trail of what was done and on whose authority. A filter
decides which events belong in the trail, and the filter is versioned. You can widen it
later and run it again over the log, because the log still holds every event. Audit
answers "what did it do". Diagnostics answers "why is it broken". They keep different
records for different lengths of time, so Whorl keeps them apart.

## Where to go next

You have finished the reading path. The [docs index](./README.md) lists every page by
task. [Configuring an agent](./configuring-an-agent.md) and [hosting](./hosting.md) are
the usual next stops when you build something real.
