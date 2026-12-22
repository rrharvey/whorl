# The inspector

<!-- covers: packages/devtools/ui/src/** packages/devtools/src/context.ts packages/devtools/src/timeline.ts packages/devtools/src/runs.ts -->

The inspector is the right-hand column of the dev tools web UI. It shows every
[run](./glossary.md#run) of the conversation as one outline that a developer opens a row
at a time, so they can see what happened without switching between panels. It answers
three questions fast: what exactly did we send to the model, what did each call use and
cost, and where did the time go.

The outline is always on screen beside the chat. It starts with every row shut. Each run
holds its [steps](./glossary.md#step) and tool calls in the order they happened, then the
rows about the run as a whole. A step holds its model call's sections: Request, Response,
Usage, Timing and Diff. A tool call holds Input, Output and Timing, and any run it
started. A shut row still shows its figures or a one-line summary, so the reader can tell
which row to open.

Every label is the record's own field name, and every value is the recorded value. A
count shows in full, a duration in whole milliseconds, and text character for character.
Nothing the record holds is left off the screen. A test lists every field of every
[event](./glossary.md#event) with the place it shows, so a new field cannot ship hidden.

The Request section always says where its text came from. A rebuild whose hash matches
the record is byte for byte what was sent. A rebuild whose hash differs shows under a
warning.

The column takes most of the screen, resizes by its edge, and can take the whole width.
[`devtools.md`](./devtools.md) covers the rest of the screen.

## The record's own words

Each label is the field's name as the event payload spells it, such as `stopReason`,
`cacheReadTokens` or `renderedBytes`, so a developer can search the code or the
[log](./glossary.md#log) for it. The sentence that explains a field sits in its tooltip.
[Record 0043](./decisions/0043-the-inspector-shows-the-records-own-words.md) explains the
choice.

Four rules follow from that one.

- **Values are recorded values.** `stopReason` reads `tool-use`, never "asked for a
  tool". A token count reads `12,345`, never `12.3k`. A duration reads `1,204 ms`.
- **Text is exact.** Request text and message text show on a tinted ground that keeps
  every space and line break. Nothing is trimmed, wrapped into Markdown or shortened. A
  message with several text parts shows each part on its own, with its media type,
  bytes, hash and tags.
- **Nothing unmeasured is shown.** A call with no `firstTokenAt` has no "first token"
  figure. A call the [price sheet](./glossary.md#price-sheet) does not cover reads
  `unpriced` with the reason. A usage field the provider did not report reads
  `not reported`, never `0`.
- **Nothing recorded is hidden.** A failure shows its `code`, `message` and `retriable`.
  Stored reasoning shows as text. A summary a compaction wrote carries a mark naming the
  messages it stands in for.

One figure is an estimate, and it says so. A [block](./glossary.md#block)'s token size
comes from the [estimator](./glossary.md#estimator) the step recorded in
`budgetEstimatorVersion`, and it carries the mark `est.` beside the exact byte count.

## The outline

[Record 0049](./decisions/0049-the-inspector-is-one-outline.md) explains why the
inspector is one outline with no tabs.

### What a run holds

A run's rows come from its report ([`run-report.md`](./run-report.md)). Each step gives a
row for the work before its request, one for its model call, one for each reply check,
and one for each tool call. A tool call's [host records](./glossary.md#host-record) sit
one level in, under the call. A run the run started sits under the tool call that started
it, with its own rows one level further in. A run the server sent no report for shows
the steps and tool calls the chat saw, without figures.

After the rows of what it did, a run has eight rows about the run as a whole:

- **start and end**: `runKind`, `agent`, `eval`, the envelope's `initiator`, `principal`
  and `traceId`, a failure, `endedBy`, and any `run.cancelled`, `run.paused` or
  `run.status.changed`. A cancelled run shows what the model had sent when it stopped.
- **waiting on**: the form that answers a client-side tool call, or the Approve and
  Decline buttons for a call that waits for [approval](./approving-tool-calls.md). It
  shows only while the run waits.
- **time**: the server's buckets, which add up to the run's elapsed time.
- **cost**: the run's full cost, the parts that add up to it and what it leaves out.
- **deviations**: every [deviation](./glossary.md#deviation) across the run's steps.
- **context check**, **scores** and **try again**.

### The figures on a row

A row shows how it came out, its four token counts, its cost, how long it took and a bar
on a time axis. The token columns hide when the column is under 720 pixels wide, and the
time bar hides under 480. Each step's Usage still has the counts, and maximize brings
them back.

A tool call's cost and a run beneath's cost are everything under them, added up. A total
that leaves something out ends in a plus sign, and its hover names what it left out.

The time axis runs from the run's first event to its last. The
[turn](./glossary.md#turn) loop runs one tool call at a time unless the tools set
`concurrent`, so the tool bars of a step overlap only for a batch. A batch's rows say
their place in it, such as `2/3`.
[Running tool calls at the same time](./running-tools-at-once.md#in-the-dev-tools) covers
the rest.

A failed run or step has a line under its row with the `code`, `retriable` and `message`
of its `run.failed` or `step.failed`.

### Reading and moving

- **Click a row** to open or shut it. Alt-click opens everything under it.
- **Shutting a row** hides what is under it without shutting it, so it opens again as it
  was.
- **Open rows stick** to the top of the column while their contents scroll, for the
  first three levels. The reader always sees which run and step they are in.
- **New runs** arrive shut and leave the reader's place alone.
- **Keys**: `j` and `k` move between the rows on screen. Inside the outline the arrows do
  too, the right arrow opens a row, the left arrow shuts it or moves to its parent, and
  `Enter` opens or shuts it.
- **Collapse all** shuts every row. **Maximize** gives the inspector the whole width,
  which suits a long request.

The URL names the focused row as `row`, and `max=1` when maximized. Opening a link opens
the path down to that row and the row itself. A link from before the outline, which
names a thing in `sel`, opens that thing's row.

### From the chat

The chat leads into the outline. A run line, a tool card's "inspect" and a step's
guardrail mark each open the path down to their row, scroll to it and flash it. A
guardrail mark opens the step's Response, where the checks are. A message's "inspect"
opens its detail in place in the chat: its `message.appended` fields, its envelope, each
part exactly as recorded, any reasoning, and where it sits on the
[path](./glossary.md#path).

## A model call's sections

### Request

The record keeps a hash of each request and never its bytes. So the server rebuilds the
request from the record with the agent's [renderer](./glossary.md#renderer) and compares
hashes. A step another renderer wrote is rebuilt with that one, when the config lists it
under `renderers`. The section opens with the outcome.

| Outcome     | What the section shows                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| `match`     | The rebuild. It is byte for byte what the provider received.                                                 |
| `mismatch`  | The rebuild, under a warning that holds both hashes.                                                         |
| Not rebuilt | The reason, the system section as sent, then the recorded tools, slots and messages, marked `as configured`. |

A step most often fails to rebuild because a [slot](./glossary.md#slot)'s source changed
after the step ran. The system section survives this, because the record states
everything the policy built it from.

The Parts view lists the request's blocks in the order the model read them. A block
belongs to one of three regions: `system`, `slots` or `transcript`. After a guardrail
asked for a retry, a fourth region, `notes`, holds the notes the loop added at the end. A
bar across the top shows each region's share of the request. Each block shows its role,
the message it came from, its exact bytes and its estimated tokens.

Marks on a block say what the policy did.

- `from config` marks the agent's own prompt, and `added by assembly` marks a part the
  policy wrote, such as the [skill](./glossary.md#skill) catalog or the date line.
- `kept` marks a message the policy never trims, because a tool declares
  `keepNewestResults`. The mark shows only when the dev tools run with the agent.
- `cache breakpoint` marks the block the request asked the provider to cache up to.
- `deviation` marks a tool result the policy wrote because the
  [conversation](./glossary.md#conversation) held none.
- `drifted` marks a slot member whose source has changed since the step.
- `summary of` marks a summary a compaction wrote, and names the messages it stands in
  for, which the request does not carry.

A block whose message kept reasoning shows the reasoning text, as stored for the
provider. Under the blocks come the tools offered with their schemas, the step's
`deviations[]`, and every setting `context.assembled` recorded, from `model` and
`modelSettings` to `restatementSteps` and `substitutions`. A setting the step did not record
reads `not recorded`. A tool a skill held back on that step shows greyed out after the
offered ones, with the skill that would offer it.

The Body view shows the request body, laid out as JSON or as the exact bytes, with a
search box and a copy button.

### Response

The section shows `stopReason`, `deltaCount`, each part of the reply as recorded, any
reasoning, and each tool call the model asked for. A failed call shows its `code`,
`status`, `retriable` and `message`, and the parts that streamed before it failed. An
abandoned call says the process that sent it died. The provider's usage object shows as
the provider sent it.

A [guardrail](./glossary.md#guardrail)'s check on the step shows here too, with its
verdict, reasons and timing. When several checks ran, each is numbered, such as
`check 1 of 2`. A retry shows what the loop did with it, how many retries the check had
used, and the note it sent the model. The section has no raw response body, because
Whorl never records one.

### Usage

A table prices the four usage fields: `inputTokens`, `cacheReadTokens`,
`cacheWriteTokens` and `outputTokens`. Each row shows the count, the price sheet's rate
and the cost. The section names the `priceSheetVersion`, so a figure can be traced to the
sheet that made it. It adds the three input rows into `request tokens`, because every
adapter reports `inputTokens` without cache reads and writes. When the provider did not
report `cacheReadTokens`, no cache share is shown. When it reported `reasoningTokens`,
that count shows below the table as the part of `outputTokens` spent reasoning.

### Timing

A table splits the call into stretches, each named by the two recorded moments it runs
between. `assembly` runs from `step.started` to `model.request.started`. Each failed
attempt runs to its `model.request.retried`, and the wait after it is the event's
`delayMs`. The last attempt splits at `firstTokenAt` and `lastTokenAt` when the provider
reported them. A stretch whose ends were not both recorded is left out. The section also
lists each retry and every event of the step with the gap since the one before.

### Diff

A provider's cache reads a request from the front and stops at the first byte that
differs from the last one. So Diff compares this request with the one before it on the
path and shows the offset of the first changed byte beside `cacheReadTokens`. It lists
the blocks as same, added, removed or changed. A run's first step compares with the last
step of the run before it, because a new turn usually extends that request. The browser
fetches the earlier request only when Diff opens. Two very long requests are compared
whole, and the section says so.

## A tool call's sections

- **Input** shows the arguments as the model wrote them, the `idempotencyKey`,
  `honorsIdempotencyKey` and any `candidateIds`.
- **Output** opens with a strip: the outcome, `durationMs`, who fulfilled the call,
  whether the tool is `effectful`, its place in a batch, the time the host's outside calls
  took, the handler's own time, and what everything under the call cost. Under the strip
  come a failure or denial with its `code` and `retriable`, `decidedBy`, an expiry's
  `timeoutMs` and `waitedMs`, the envelope's `fulfilledBy`, the result the model read,
  `endTurn`, the slot writes the tool asked for with what became of each, and the host's
  records.
- **Timing** shows the call's events with the gaps between them.

## The conversation row

The conversation row opens from the cost in the page header too. It shows how many runs
no other run started, the total cost, the wall clock time and the time spent in runs.
Each of those runs has a row with its outcome, its cost and its elapsed time. Three
tables then show where the money went, by model, by tool and by kind of host record.

Under the tables come the conversation's own events: `conversation.agent.bound`,
`branch.created`, `path.moved`, `conversation.archived`, `conversation.unarchived`,
`conversation.deletion.marked`, and any slot write no tool call made.

## The same answers without the screen

Each section ends with the `whorl` command that prints the same answer as JSON, with a
button that copies it. A coding agent reading a run gets what the screen shows.

- `GET /runs/:id/steps/:n/request` and `whorl runs request` return the rebuild with its
  `blocks`, `tools` and `record`. The `record` comes back even when the step cannot be
  rebuilt.
- `GET /conversations/:id/events` returns `calls`, one entry per model call with its cost
  and rates, and every event with its envelope.
- `whorl runs trace <runId> --step N` and `--tool-call ID` narrow a run's trace to one
  step or one tool call.
- `whorl runs report` and `whorl conversations report` return the reports the run and
  conversation rows show ([`run-report.md`](./run-report.md)).

## Open issues

- Provider request id ([#77](https://github.com/rrharvey/whorl/issues/77))
- Budget fill, with a budget that fits the model ([#117](https://github.com/rrharvey/whorl/issues/117))
- Request diff in the CLI ([#79](https://github.com/rrharvey/whorl/issues/79))
