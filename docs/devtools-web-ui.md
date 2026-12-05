# The dev tools web UI (`@rrharvey/whorl-devtools-ui`) is two things at once. It is the

screen where a person reads what the framework recorded. It is also the client a
developer talks to their agent through while they build it. You do not write a chat loop.
You type into the browser, and the answer arrives on the same screen.

The conversation screen has four levels of detail, and it opens on the first. The chat
shows messages, tool calls and one line per run. A tool call, a run line or a fork opens
in place. The side panel shows one selected thing in full. The event stream shows every
recorded event. Each level is reached from the thing it describes.

The UI learns about its own writes by reading the log. So what you watch while you chat
is the record itself.

Four actions make the UI a client: say something, read the reply as chat, reply from an
earlier message to start a fork, and answer a run that is waiting on a tool.

Trying things is safe because it goes through the eval harness. Editing a prompt and
running again is a replay under a variant, so the recorded run is never changed.

Live text streams only for runs this server hosts, because streamed text never enters
the log.

The side panel for a model call rebuilds what the model saw and shows the hash check
beside it. [`devtools-inspector.md`](./devtools-inspector.md) covers the side panel.
[`devtools.md`](./devtools.md) covers the package, the server, and the CLI.

## Four levels of detail

The screen shows the least a reader needs first. We chose this order because the old
screen opened on the event stream, and a reader met `step.started` rows before they saw
what the model said.

| Level           | What it shows                                                        | How a reader gets there                       |
| --------------- | -------------------------------------------------------------------- | --------------------------------------------- |
| Chat            | Messages, tool calls as one-line cards, one summary line per run     | Opening a conversation                        |
| Opened in place | A tool call's arguments and result, a run's calls, a fork's ways     | Clicking the card, the run line or the marker |
| Side panel      | One message, tool call, model call or run, in full                   | "Inspect" on a thing, or clicking a call      |
| Summary         | The whole conversation's cost and time, run by run                   | Clicking the cost in the header               |
| Event stream    | Every event on the path, with run lanes, lenses and each raw payload | "Events" in the header, or "show events"      |

**The chat draws replies as Markdown.** The UI parses a reply into plain objects and
builds one element per object, with every word in a text node. It never sets
`innerHTML`. A reply that holds a `<script>` tag shows those characters and runs
nothing. A link may point only at `http`, `https` or `mailto`. A picture shows as a link,
because the dev tools never fetch a file a reply names. "Raw" on a reply shows the text
as the model wrote it. We wrote a small parser and added no dependency, because the
safety rule is easier to keep in 300 lines we own.

**A reply a guardrail checked wears its verdict.** The badge reads `checked`,
`replaced`, `edited` or `check failed`, with the host's reasons beside it. Clicking it
opens the step's model call, where the Response tab shows the check in full. A run whose
check changed or blocked a reply says so on its run line, because a blocked reply leaves
no message to wear the badge.

**Tool calls sit in the chat column.** A card shows the tool's name, its arguments on one
line, how the call came out and how long it took. A reply that only calls tools shows as
its cards alone.

**A run line sums up one run.** It sits under the last thing the run produced and shows
the outcome, the step count, the wall clock time, the tokens sent and received, and what
the run cost in full. That cost holds the run's own model calls, the host's records of
outside calls, and every run inside it. A cost that leaves something out reads "at
least", because it is a floor and not the bill. The line also marks failed tool calls and
retried model requests. A reader should never have to open a deeper level to learn that
something went wrong. A run inside another run, such as a compaction, gets its own line
that names the run it sits inside. Its cost also counts in its parent's. An open run line
lists everything the run did as a table, with each tool call's host records and each run
inside it nested where they ran.

**The header shows what the whole conversation spent.** It counts every branch, because
a branch nobody is looking at was still paid for. The server adds the conversation up and
sends it with the timeline. It adds only the runs that no other run started, because each
of those already holds the runs inside it and the host's records. The header also shows
the time those runs took, added up. Clicking it opens the whole conversation in the side
panel, run by run, with where the money went by model, by tool and by kind of host
record. When the server could not read the host's records, the header says so with a
badge, so a missing figure never reads as a zero.

**Cost arrives with the timeline.** The timeline route already reads every run's events.
So the server builds each run's report from those same events and returns the reports
with the timeline. One request then covers every run line, the header and the side
panel. [`run-report.md`](./run-report.md) describes the report. We used to
fetch a run's cost only when its side panel opened. Showing cost on every line that way
would have taken one request per run, and each request read the run's events again.
Money shows only when the host gives `whorl-dev` a price sheet. Without one, the cost
reads `unpriced` and the tokens still show.
[`configuring-an-agent.md`](./configuring-an-agent.md#showing-what-it-costs) shows how to
set prices. A figure that some calls could not be priced for names how many it left
out.

**The side panel shows one thing in full.** A model call and a tool call have tabs. A run,
a message and the whole conversation have sections. Labels are the record's field names, and text shows
exactly as recorded. [`devtools-inspector.md`](./devtools-inspector.md) covers each panel.

**Only the event stream counts "as of this event".** The side panel for an event shows
what had been spent, what was still waiting, and where the event sits on the path, all
counted up to that event and no further. The panels for a run or a model call count the
whole of that thing. Every panel links both ways: from a thing to its rows in the stream,
and from an event up to its tool call, model call and run.

The chosen view rides in the URL as `view=events`. A link that names an event opens on
the stream. Any other link opens on the chat.

## The web UI is the development client

You do not write a chat loop or a `main` that prints answers. A message you type is an
ordinary `appendMessage` against the head you can see, the answer is `runTurn`'s events
arriving in the stream you are watching, and the UI learns about its own writes the way
every other reader does, by reading. There is no private channel between the composer and
the screen, so what you watch while you chat is the record itself. That is the
framework's central claim, demonstrated on every message. What you type carries the dev
tools' own stable stand-in id as `principal`, so audit reads a message typed here the way
it reads one from any client.

Four verbs make the UI a client, and all four are built:

- **Say something.** A composer over the send route, refused cleanly with a 409 when the
  head moved while you typed. A sidebar field opens a conversation id whether or not it
  exists yet. The first send is what creates the conversation.
- **Read it as chat.** The screen opens on the path as a chat, with replies drawn as
  Markdown and tool calls in the same column. The event stream shows what a chat leaves
  out: every step, every timing, every raw payload.
- **Reply from an earlier message.** Any message offers "reply here": the send becomes
  a fork cut at that node, through the same `createBranch` command every fork uses, with
  `expectedHeadNodeId` still guarding the live head and reason `'fork'` recorded.
- **Answer a suspended run.** The side panel for a run checks `GET /runs/:id/suspended`, which runs
  the same fold `resumeTurn` runs before it will act. It shows the waiting tool's name
  and recorded arguments (a dropped secret stays dropped) and a small form. Submitting
  posts to `POST /runs/:id/resume`, which awaits `resumeTurn` fully, because its typed
  refusals, a stale call id, an expired suspension, produce no event and the caller has
  to see them directly. The developer answering as the tool is
  what a client-side tool is, with the developer as the client.

All write routes need an injected host and answer 501 without one. Everything typed here
is evented like everything else, so a morning of chatting at your agent reads back the
same way an agent's overnight investigation does.

## Trying things

The safety story is the eval harness's, restated because it is why handing this surface
to a coding agent is sane:

- **Edit a prompt and rerun** is a replay under a variant whose delta is the prompt. The
  recorded run is never modified. The output is a new run to diff against it.
- **An effectful tool never runs live under replay**, a fact about control flow, never a
  configuration the agent could get wrong.
- **An experiment cannot be declared without a spend ceiling**, so "the agent burned the
  budget overnight" is bounded by a number a person wrote down.
- **Everything the dev tools run is evented**, so an agent's overnight investigation is
  itself a set of runs you can read in the morning. The reviewer is auditable by the
  tools it used.

Two verbs are curation: **promote to case** takes the run on screen into a dataset
through capture, and **annotate** records a person's judgment as a score row in the same
store scorers write, so human labels and scorer output land in one place. Both await
wiring, per the gaps listed in
[`devtools.md`](./devtools.md#where-this-stands).

## Live things

**A live token stream exists only for runs this server itself hosts.** Transient events
never enter the log, and the writer's `sink` is the only place they pass. In-process, the
dev tools claim a sink through the `tee` helper. Across a process boundary there is
nothing to subscribe to, so a run hosted elsewhere shows its durable events and the view
says so instead of pretending.

**Durable events push in-process and poll across processes.** Where the server shares a
process with the writer, the stream hub feeds the browser immediately. Where it reads a
database another process owns, the hub's poll notices a second or two later, which is the
limit the driver contract has no cross-process seam to beat. Polling a local SQLite file
is cheap enough to be the permanent answer until proven otherwise.

## What the web UI shows

Each view, the reader it folds, and the one check that makes it more than a pretty
printer:

| View                | Folds                                          | The check it can show                                           |
| ------------------- | ---------------------------------------------- | --------------------------------------------------------------- |
| Conversation tree   | The conversation fold                          | Branch reasons; which path is live; what a fork abandoned       |
| Event stream        | The conversation's streams, in order, live     | Where the time went, per step, per call                         |
| Context inspector   | `context.assembled` through `replay`           | The rebuild's hash equals `renderedHash` — shown, never assumed |
| Deviations timeline | `deviations[]` across a conversation's runs    | When truncation started biting; when a slot drifted             |
| Cost                | The metrics store, nested by `parentRunId`     | Sub-runs visible inside their parent                            |
| Divergence diff     | Source and replay logs side by side            | First departure highlighted; match tier on every answered call  |
| Experiment          | The experiment store's distributions           | Spend against the ceiling; no winner declared                   |
| Dataset             | The dataset store                              | Membership by version; what an erasure sweep removed            |
| Health              | `readerLag`, checkpoints, stalled runs, faults | What is quietly holding a deletion; what died without an event  |

The sidebar lists a tenant's conversations, most recently active first. Each row shows the
first line of the conversation's first user message, or its id when nobody has said
anything yet, and how long ago it last changed, with the exact time in the tooltip. The
filter box matches either the id or that first line. The list refreshes whenever the
conversation on screen gains events, so a conversation appears as soon as its first message
lands. With more than one tenant in the
database, the screen opens on the one that was active most recently, since that is the one
whoever just used the application wants to see, and the picker switches. The picker shows
the name the host gave a tenant, when it gave one. A deep link into another tenant still
needs the picker, because nothing in the URL says which tenant a conversation id belongs
to.

A database with no conversations lists no tenants, because a tenant appears only once a
message has been written under it. The sidebar then shows a tenant id field in place of
the picker. Any id works. The UI sends it as `?tenant=` on every request, and the first
message creates the tenant. We put the field in the UI and left the server alone, because
the server never guesses a tenant and a default would be a guess.

The event stream draws a line down the left for each run, with a number where the run opens
and a smaller number where each of its steps opens. A compaction or a sub-agent is a run
inside the run that set it going, and its events sit in the middle of its parent's. The
stream draws that inner run one lane further in and keeps the parent's line going beside
it. Each
run opens once, on its first row, and closes once, on its last.

A host that passes a host records provider gets its own rows in the stream. Each one sits
under the tool call it was made in, or under its run's last row before it started when it
names no call. It is drawn in the run's lane, smaller and fainter than an event, with the
host's `kind` where an event shows its type. A click opens it in the side panel: its
label, the tool call it was made in, its outcome, cost and facts, and its payload as JSON.
The arrow keys pass over it, because it is not an event and has no place in any fold. In
the chat, a record shows as one line inside the card of the tool call it was made in,
and as a row under that call in the run's table.

The run's cost counts the host's records. We used to keep the host's figure on a line of
its own under the money whorl priced, so the two never merged. We merged them once the
server could price a record's tokens and meters with the same price sheet as whorl's own
calls, and could name every record it could not price. The run panel lists the parts that
add up to the total, so a reader still sees what came from the host.

The screen reads the records out of the run reports on the timeline. It no longer asks
`GET /conversations/:id/host-records`, which stays for other readers.

The side panel for a model call rebuilds the request the model was sent and checks its
hash against the record. No provider dashboard can offer that view. A step with slots
rebuilds only on a server that holds the agent's resolvers, because a `ref` member's record
is its pointer and the hash of its text, never the text. `whorl-dev` holds them whenever it
runs the agent. A step whose slot source has changed since reports the check as
unavailable. It never reports it as a mismatch, because the record is not at fault. A step
written by another version of the assembly policy or the renderer reports unavailable for
the same reason. `GET /runs/:id/slots` and `whorl runs slots` report what each slot showed
the model, and [`devtools-inspector.md`](./devtools-inspector.md#request) covers how the
panel shows the request.

## Open issues

- Human annotator identity ([#33](https://github.com/rrharvey/whorl/issues/33))
- Live token relay ([#34](https://github.com/rrharvey/whorl/issues/34))
- Missing dev tools views ([#72](https://github.com/rrharvey/whorl/issues/72))
