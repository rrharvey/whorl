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
beside it. [`devtools.md`](./devtools.md) covers the package, the server, and the CLI.

## Four levels of detail

The screen shows the least a reader needs first. We chose this order because the old
screen opened on the event stream, and a reader met `step.started` rows before they saw
what the model said.

| Level           | What it shows                                                        | How a reader gets there                       |
| --------------- | -------------------------------------------------------------------- | --------------------------------------------- |
| Chat            | Messages, tool calls as one-line cards, one summary line per run     | Opening a conversation                        |
| Opened in place | A tool call's arguments and result, a run's steps, a fork's ways     | Clicking the card, the run line or the marker |
| Side panel      | One message, tool call, model call or run, in sections               | "Inspect" on a thing, or clicking a step      |
| Event stream    | Every event on the path, with run lanes, lenses and each raw payload | "Events" in the header, or "show events"      |

**The chat draws replies as Markdown.** The UI parses a reply into plain objects and
builds one element per object, with every word in a text node. It never sets
`innerHTML`. A reply that holds a `<script>` tag shows those characters and runs
nothing. A link may point only at `http`, `https` or `mailto`. A picture shows as a link,
because the dev tools never fetch a file a reply names. "Raw" on a reply shows the text
as the model wrote it. We wrote a small parser and added no dependency, because the
safety rule is easier to keep in 300 lines we own.

**Tool calls sit in the chat column.** A card shows the tool's name, its arguments on one
line, how the call came out and how long it took. A reply that only calls tools shows as
its cards alone.

**A run line sums up one run.** It sits under the last thing the run produced and shows
the outcome, the step count, the wall clock time, the tokens sent and received, and what
the run cost. It also marks failed tool calls and retried model requests. A reader should
never have to open a deeper level to learn that something went wrong. A run inside
another run, such as a compaction, gets its own line that names the run it sits inside.
Its cost sits on its own line and stays out of its parent's.

**The header shows what the whole conversation spent.** It counts every branch, because
a branch nobody is looking at was still paid for. It also counts runs inside runs.

**Cost arrives with the timeline.** The timeline route already reads every run's events.
So the server prices each run from those same events and returns the figure with the
run. One request then covers every run line, the header and the side panel. We used to
fetch a run's cost only when its side panel opened. Showing cost on every line that way
would have taken one request per run, and each request read the run's events again.
Money shows only when the host gives `whorl-dev` a price sheet. Without one, the cost
reads `unpriced` and the tokens still show.
[`configuring-an-agent.md`](./configuring-an-agent.md#showing-what-it-costs) shows how to
set prices. A figure that some calls could not be priced for names how many it left
out.

**The side panel has sections and no tabs.** Each kind of thing gets the sections that
apply to it. A model call shows its timings and tokens, the context check for its step,
and what the model saw: the system prompt, the tools offered and the messages. A run
shows how it came out, the context check for every step, what it cost, how it scored, and
the form that answers a waiting tool call. A tool call shows its events, arguments,
result and host records. A message shows where it sits on the path. The old panel had six
fixed tabs, and most were empty for any given row.

The system prompt a model call shows is the one the model was sent. That includes the date
line and the notice on reading slot content, which the policy adds after the agent's own
prompt. The record keeps only the agent's prompt, so the server takes the rest from its
rebuild of the request. A step whose request cannot be rebuilt shows the agent's prompt
alone, marked "as configured."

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
the chat, a record shows as one line inside the card of the tool call it was made in. The
side panel for a run adds what the host's records under that run cost as its own line
under the money whorl priced, so the two sources never merge into one figure.

The side panel for a model call shows what the model was offered, beside the system
prompt and the messages. Each tool shows its name, its description, and its input schema
behind a fold. A step whose record only points back at an earlier statement keeps the
last list standing, the same way the prompt does.

The side panel for a model call also shows what each slot put in front of the model. A
slot is named state the agent shows the model outside the messages, such as a user's
settings or a profile a hook loads each turn. Each member sits where the model read it:
between the system prompt and the messages when the agent puts slots first, and after the
messages otherwise. Each member shows inside the `<untrusted_data>` or `<context>` tag the
policy wrapped it in, because the tag is part of what the model read. A `value` member's
text comes from the record. A `ref` member's record
holds only a pointer and the hash of its text, so the server asks the agent's own resolver
for the text again and compares hashes. A match means the panel shows what the model saw.
A mismatch shows the text with a "changed" mark, because the source has moved since that
step. A server started without the agent shows the pointer and says why there is no text.
`GET /runs/:id/slots` and `whorl runs slots` answer with the same report.

Under that, the panel shows the request as sent. The record keeps only a hash of each
request, so the server rebuilds the request with the agent's renderer and checks the hash.
A match means the body on screen is byte for byte what the provider received. The body is laid out as JSON to read, and
"exact bytes" shows it as sent. `GET /runs/:id/steps/:n/request` and `whorl runs request`
answer with the same rebuild.

The context inspector is the view worth building first, because no provider dashboard can
offer it. It shows the exact bytes the model saw at any step, rebuilt from the record,
with the hash check on screen saying the rebuild is real. A step with slots rebuilds only
on a server that holds the agent's resolvers, because a `ref` member's record is its pin,
never its text. `whorl-dev` holds them whenever it runs the agent. A step whose slot source
has changed since reports the check as unavailable. It never reports it as a mismatch,
because the record is not at fault. A step written by another version of the assembly
policy or the renderer reports unavailable for the same reason.

## Open issues

- Human annotator identity ([#33](https://github.com/rrharvey/whorl/issues/33))
- Live token relay ([#34](https://github.com/rrharvey/whorl/issues/34))
- Missing dev tools views ([#72](https://github.com/rrharvey/whorl/issues/72))
