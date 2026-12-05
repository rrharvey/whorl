# The inspector

The inspector is the side panel of the dev tools web UI, and the table of calls under each
run line. It answers three questions fast: what exactly did we send to the model, what did
each call use and cost, and where did the time go.

Every label is the record's own field name, and every value is the recorded value. A
count shows in full, a duration shows in whole milliseconds, and text shows character for
character. The panel shows nothing the record does not hold.

A [run](./glossary.md#run) opens as a [trace](./glossary.md#trace) with a row for everything it did, nested where it ran. Each row
has tokens, cost, time taken and a bar on a shared time axis.

The model call panel has five tabs. Request shows the request block by block, or as the
body the provider received. Response shows the answer. Usage prices each token count.
Timing splits the latency into the stretches the record can tell apart. Diff compares the
request with the one before it and names the first changed byte.

The Request tab always says where its text came from. A rebuild whose hash matches the
record is byte for byte what was sent. A rebuild whose hash differs shows under a warning.
A [step](./glossary.md#step) that cannot be rebuilt still shows its system section exactly. The rest shows as
recorded, marked `as configured`.

The panel takes half the screen, resizes by its edge, and can take the whole width.
[`devtools.md`](./devtools.md) covers the rest of the screen.

## The record's own words

The first panel described a call in plain sentences. A developer then had to translate
"the last word" back to `stopReason` before they could search the code or the [log](./glossary.md#log) for it.
We dropped the sentences. A label is now the field's name as the [event](./glossary.md#event) payload spells it,
such as `stopReason`, `cacheReadTokens` or `renderedBytes`. The sentence that explains a
field sits in its tooltip.

Three rules follow from that one.

- **Values are recorded values.** `stopReason` reads `tool-use`, never "asked for a
  tool". A token count reads `12,345`, never `12.3k`. A duration reads `1,204 ms`.
- **Text is exact.** Request text and message text show in a fixed-width box that keeps
  every space and line break. Nothing is trimmed, wrapped into Markdown or shortened.
- **Nothing unmeasured is shown.** A call with no `firstTokenAt` has no "first token"
  figure. A call the [price sheet](./glossary.md#price-sheet) does not cover reads `unpriced` with the reason.

One figure is an estimate, and it says so. A [block](./glossary.md#block)'s token size comes from the [estimator](./glossary.md#estimator)
the step recorded in `budgetEstimatorVersion`, and it carries the mark `est.` beside the
exact byte count. The server leaves the estimate out when the record names an estimator it
does not have.

## The run trace

Opening a run line in the chat shows the run as a table, read from the run's report
([`run-report.md`](./run-report.md)). Each step gives a row for the work before its
request, one for its model call, one for its reply check, and one for each tool call. A
tool call's [host records](./glossary.md#host-record) sit one level in, under the call. A run the run started sits
under the tool call or step it ran in, with its own rows one level further in. A row shows
the name, how it came out, its four token counts, its cost and how long it took.

A tool call's cost and a run beneath's cost are everything under them, added up. The total
row is the run's complete cost. A total that leaves something out ends in a plus sign, and
its hover names what it left out.

The last column is a time axis. The run's first event is the left edge and its last event
is the right edge. Each row draws a bar where it ran. The [turn](./glossary.md#turn) loop runs one tool call at
a time, so the tool bars of a step never overlap. A [host](./glossary.md#host) record's bar sits inside its tool
call's. The hover of a model call's bar gives the wait the [adapter](./glossary.md#adapter) planned between
retries. The report never draws that wait as a measured stretch, because it is a plan and
not a measurement.

The table reads its own width. In a narrow column it drops the cache columns, then the
time axis and the cost, then the outcome. The same table sits at the top of the run panel.

The reports arrive with the [conversation](./glossary.md#conversation)'s events. That route already read every run's
events, so it builds each run's report from them and returns the reports in the same
answer.

## The model call panel

A strip under the title holds the figures a reader wants on every tab: `stopReason`, the
token counts, cost, latency, time to the first token, retries, and how the rebuild came
out.

We gave this panel tabs. The 0.9.3 panel had sections and no tabs, and a model call's
sections had grown into one long scroll with the request at the bottom. Each tab now
answers one question, and Request comes first because it is the question asked most.

### Request

The record keeps a hash of each request and never its bytes. So the server rebuilds the
request from the record with the agent's [renderer](./glossary.md#renderer) and compares hashes. The tab opens with
the outcome.

| Outcome     | What the tab shows                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `match`     | The rebuild. It is byte for byte what the provider received.                                                 |
| `mismatch`  | The rebuild, under a warning that holds both hashes.                                                         |
| Not rebuilt | The reason, the system section as sent, then the recorded tools, slots and messages, marked `as configured`. |

On a mismatch we show the rebuild and keep the warning in view. The rebuild is still the
closest thing to what was sent, and hiding it would leave the reader with less.

A step most often fails to rebuild because a [slot](./glossary.md#slot)'s source has changed since the step ran.
A slot holding a file by reference reads the file again, and an edited file does not have
the recorded hash. The system section survives this. The policy builds it from the agent's
prompt, the date, each slot's trust and the number of tools offered, and the record states
all four. So the server rebuilds that section on its own and the tab shows it as the block
that was sent, with its `from config` and `added by assembly` marks. A developer can then
read the notice on slot content and tool results even when the rest of the request is
gone. The server leaves the section out only when the step names a policy version this build
does not carry, or when the record points back at a statement the [stream](./glossary.md#stream) does not hold.

The Parts view lists the request's blocks in the order the model read them. A block
belongs to one of three regions: `system`, `slots` or `transcript`. A slot is named state
the agent shows the model outside the messages, such as a user's settings. A bar across the
top shows each region's share of the request. Each block shows its role, the message it
came from, its exact bytes and its estimated tokens.

Marks on a block say what the policy did.

- A system part reads `from config` when it is the agent's own prompt, and
  `added by assembly` when the policy wrote it, such as the [skill](./glossary.md#skill) catalog, the date line
  or the notice on reading slot content.
- `kept` marks a message the policy never trims, because a tool declares
  `keepNewestResults` and this is one of its newest results or the call that asked for
  one. The mark needs the agent's tools, so it shows only when the dev tools run with the
  agent.
- `cache breakpoint` marks the block the request asked the provider to cache up to.
- `deviation` marks a tool result the policy wrote because the conversation held none.
- `drifted` marks a slot member whose source has changed since the step.

Under the blocks the tab lists the tools offered with their schemas, the step's
`deviations[]`, and the recorded settings: model, sampling, tool choice, and the versions
of the [assembly policy](./glossary.md#assembly-policy) and the renderer.

The Body view shows the request body. "Laid out" formats it as JSON to read, and "exact
bytes" shows it as sent. A search box marks every match, and a button copies the body. We
left out "copy as curl", because the body is the part the record can vouch for and a
provider's URL and headers are not in it.

### Response

The tab shows `stopReason`, `deltaCount`, the reply as recorded, and each tool call the
model asked for with its arguments. A failed call shows its `code`, `message` and `status`.
The provider's usage object shows as the provider sent it. A [guardrail](./glossary.md#guardrail)'s check on the
step shows here too: its id and version, the verdict and reasons, how long it took, the
head node and tool calls it was given, and on a replace, an edit or an error the text the
model wrote. The section ends with the run id and step id a host keys its own record of
the check by, because a model call made inside the check is not in the log. The tab has no raw response body, because whorl never records one.

### Usage

A table prices the four usage fields: `inputTokens`, `cacheReadTokens`, `cacheWriteTokens`
and `outputTokens`. Each row shows the count, the price sheet's rate and the cost. The
panel names the `priceSheetVersion`, so a figure can be traced to the sheet that made it.

The tab adds the three input rows into `request tokens`. That sum assumes `inputTokens`
leaves out cache reads and cache writes. A second table lists every call of the run with a
running total, so a reader sees which call cost the most.

### Timing

A bar and a table split the call into stretches. Each row names the two recorded moments
it runs between.

- `assembly` runs from `step.started` to `model.request.started`.
- Each failed attempt runs to its `model.request.retried`, and the wait after it is the
  event's `delayMs`.
- The last attempt splits at `firstTokenAt` and `lastTokenAt` when the provider reported
  them.

A stretch whose ends were not both recorded is left out. The tab also lists each retry
with its `code`, `status`, `retryAfterMs` and `delayMs`, and every event of the step with
the gap since the one before.

### Diff

A provider's cache reads a request from the front and stops at the first byte that
differs from the last one. So the tab compares this request with the one before it and
shows the offset of the first changed byte beside `cacheReadTokens`. Under that it lists
the blocks as same, added, removed or changed, and a changed block shows line by line.

A run's first step compares with the last step of the run before it on the [path](./glossary.md#path). A new
turn usually extends the last request of the turn before, so that is the comparison that
explains its cache read. The browser fetches the earlier request only when the tab opens.

## The other panels

**A tool call** has three tabs. Input shows the arguments as the model wrote them. Output
shows the result the model read, and the host's records for the call. Timing shows the
call's events with the gaps between them. The strip shows the outcome, `durationMs`, who
fulfilled the call and whether the tool is effectful. It also shows the time the host's
outside calls took, the handler's own time, and what everything under the call cost.

**A run** shows its trace and where its time went, in the server's buckets: before each
request, model calls, reply checks, tool calls, the wait on a client, runs beneath, and
everything else. The buckets add up to the run's elapsed time. The wait on a client is
also left out of active time, because a paused run is not a slow agent. The panel then
shows the run's full cost, the parts that add up to it and what it leaves out, every
[deviation](./glossary.md#deviation) across its steps, the context check, its scores, and the form that answers a
waiting tool call.

**The whole conversation** opens from the cost in the page header. A strip shows how many
runs no other run started, the total cost, the wall clock time and the time spent in runs.
Below it, each of those runs has a row with its outcome, its cost and its elapsed time.
A row opens its run. A run that another run started is inside its parent's row, so its
cost counts once. The cost section shows the parts that add up to the total. Three tables
then show where the money went, by model, by tool and by kind of host record. A tool's
amount holds any run it started, and that run's own tools have rows too, so the tool
amounts can add up to more than the total.

**A message** shows its `message.appended` fields, its text exactly as recorded, and where
it sits on the path.

## Moving around

The panel opens at half the screen. Dragging its left edge resizes it, and the browser
remembers the width. "Maximize" gives it the whole width, which suits a long request.

With a call open, `j` and `k` move to the next and the previous row of the run's trace.
The number keys pick a tab. `Escape` closes the panel.

The URL carries what is open, which tab, and whether the panel is maximized, as `sel`,
`tab` and `max`. A link to a model call's Diff tab opens on that tab.

## The same answers without the screen

Each panel ends with the `whorl` command that prints the same answer as JSON, with a
button that copies it. A coding agent reading a run gets what the screen shows.

- `GET /runs/:id/steps/:n/request` and `whorl runs request` return the rebuild with its
  `blocks`, `tools` and `record`. The `record` comes back even when the step cannot be
  rebuilt.
- `GET /conversations/:id/events` returns `calls`, one entry per model call with its cost
  and rates, and the price sheet's version and currency.
- `whorl runs trace <runId> --step N` and `--tool-call ID` narrow a run's trace to one
  step or one tool call.
- `GET /runs/:id/report` and `whorl runs report` return one turn's time split and full
  cost, with host records and runs beneath nested.
  [`run-report.md`](./run-report.md) describes the report.
- `GET /conversations/:id/report` and `whorl conversations report` return the whole
  conversation added up, with a row for each run no other run started. The conversation
  panel shows it.

## Open issues

- Usage fields across providers ([#45](https://github.com/rrharvey/whorl/issues/45))
- Provider request id ([#142](https://github.com/rrharvey/whorl/issues/142))
- Budget fill ([#143](https://github.com/rrharvey/whorl/issues/143))
- Request diff in the CLI ([#144](https://github.com/rrharvey/whorl/issues/144))
