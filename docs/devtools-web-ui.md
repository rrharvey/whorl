# The dev tools web UI

The dev tools web UI (`@rrharvey/whorl-devtools-ui`) is two things at once. It is the
screen where a person reads what the framework recorded. It is also the client a
developer talks to their agent through while they build it. You do not write a chat loop.
You type into the browser, and the answer arrives as events on the same screen.

The UI learns about its own writes the way every other reader does, by reading the log.
No private channel joins the composer to the screen. So what you watch while you chat is
the record itself.

Four actions make the UI a client: say something, read the path as chat, reply from an
earlier message to start a fork, and answer a run that is waiting on a tool.

Trying things is safe because it goes through the eval harness. Editing a prompt and
running again is a replay under a variant, so the recorded run is never changed. An
effectful tool never runs live under replay.

Live text streams only for runs this server hosts, because streamed text never enters
the log. Durable events arrive at once in the same process and after a short poll across
processes.

The views each fold one reader and show one check. The context inspector comes first,
because it rebuilds the exact bytes the model saw and shows the hash that proves it.
[`devtools.md`](./devtools.md) covers the package, the server, and the CLI.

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
- **Read it as chat.** A header toggle folds the path on screen into plain turns, who
  said what, tool turns called out. Flip back to the event stream to see what a
  transcript leaves out: the runs, the timings, the forks not taken.
- **Reply from an earlier event.** Any message row offers "reply here": the send becomes
  a fork cut at that node, through the same `createBranch` command every fork uses, with
  `expectedHeadNodeId` still guarding the live head and reason `'fork'` recorded.
- **Answer a suspended run.** The run tab checks `GET /runs/:id/suspended`, which runs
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
The arrow keys pass over it, because it is not an event and has no place in any fold. The
run tab adds what the host's records under that run cost as its own line under the money
whorl priced, so the two sources never merge into one figure.

The context tab shows what the model was offered, beside the system prompt and the message
path. Each tool shows its name, its description, and its input schema behind a fold. A step
whose record only points back at an earlier statement keeps the last list standing, the
same way the prompt does.

The context inspector is the view worth building first, because no provider dashboard can
offer it. It shows the exact bytes the model saw at any step, rebuilt from the record,
with the hash check on screen saying the rebuild is real. One stated caveat: a slot-bearing
payload rebuilds fully only for a host holding its resolvers, because a `ref` member's
record is its pin, never its text.

## Open issues

- Human annotator identity ([#33](https://github.com/rrharvey/whorl/issues/33))
- Live token relay ([#34](https://github.com/rrharvey/whorl/issues/34))
- Missing dev tools views ([#72](https://github.com/rrharvey/whorl/issues/72))
