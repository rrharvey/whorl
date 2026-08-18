# Dev tools

Where a person — or a coding agent working on their behalf — reads what the framework
recorded, and tries things against it.

Companion to `eval-harness.md`, `diagnostics.md`, and `metrics-and-cost.md`, and the place
their "not covered here: dashboards and result UI" lines have been pointing. Not covered
here: the web UI's own internals — it is a consumer of the surface this document defines,
and its look is not a design decision the framework has to hold still. Statistical
inference stays in the eval document's "not covered" list; production alerting stays in
diagnostics' list, because an operator's pager is a destination concern and this is a
development tool.

## Where this stands

**Built:** `packages/devtools` — the library, the HTTP server, and the `whorl` CLI — covers
every reading view this document names except the deviations timeline: tenants,
conversations, the tree, runs, a run's trace, the context inspector (`verifyRun`, with a
three-way `clean`/`diverged`/`incomplete` status rather than one collapsed boolean), cost at
both scopes, mode 0 scoring, health (reader lag, stalled runs, expired suspensions, and a
fault-file tail when a host points it at one). Mode 1 replay and the divergence comparison —
"trying things" — are built and wired into both skins, including the one-delta `editPrompt`
shortcut. `packages/devtools-ui` is the web UI this document called for — Vite and SolidJS,
built around one screen rather than a page per view: the conversation's recorded event stream,
with a rail folding the world as it stood at the selected event, lenses over the rows, and a
keyboard cursor. There is now only that one screen. A run used to have its own page behind it,
reachable by typing a URL and by nothing else; what was worth keeping there has moved into the
rail as a sixth view, `run`, which steps back from the row to the whole run it belongs to — how
it came out, whether its recorded context still rebuilds to the same bytes, what it scored, and
what it cost. Replaying a run opens over the screen from there, because trying something is an
action and the rail otherwise only reports. The trace view is gone rather than moved: the event
stream already shows a run's events in order, with timings, and the rail shows any one of them
in more detail than the trace table did. Deviations timeline, Experiment, and Dataset still have
no reader, so they show nothing. Health has no screen of its own and is not going to get one as
this table describes it: `healthReport` answers for one conversation, so the question a health
dashboard usually exists for — is anything anywhere stuck — is not one it can be asked. What it
knows that the event stream cannot show is warnings about the conversation already open, so that
is where they are: a strip at the top of the conversation screen, drawn only when there is
something wrong. A suspension past its deadline, a run whose last record leaves a model call
open, and a projection that has not folded to the end. None of the three is in the log, because
none is something the framework saw happen — a deadline passing is not an event. The lag rows
earn their place twice over: a run whose cost reads as nothing is either a run that spent nothing
or a metrics projection that has not caught up, and only this says which.

The fault tail is the one part left out, and the reason is the same shape as the cost caveat
below. `healthReport` reads the last lines of the diagnostics file and keeps the faults, filtered
by nothing else. `FaultRecord.stream` is optional and, as its own comment says, commonly absent —
so a conversation cannot be filtered for without dropping the usual case. Showing every fault the
host wrote under one conversation's heading would be worse than not showing it, so it waits for
either a fault query that takes a scope or a screen that does not claim one. That screen is **live**: it watches the conversation
and folds arriving events into what is already shown, so the cursor, the lit lenses and the
pinned rail tab all survive a run writing underneath them. `packages/devtools`
also gained `whorl-serve`, a standalone bin that boots `createDevtoolsServer` against a real
database and the built UI directory; it ships with no `host` by default, the same posture the
`whorl` CLI already takes, but a `--host-module <path>` flag dynamically imports a caller's own
`HostOptions` so `verify` and `replay` are reachable without writing a bin from scratch.

Tailing is pushed, over SSE, the shape "Live things" below describes.
`GET /conversations/:id/stream` holds a connection open and writes one line down it whenever
any of the conversation's streams grows — the conversation's own, and each run's, picked up as
runs start. The line says only that something changed. What changed is answered by asking for
the timeline again, so the fold that builds it lives in one place and the live screen cannot
drift from the reloaded one. Where `whorl-serve` is itself the writer, that is immediate; where
it reads a database another process owns, the hub's poll notices a second or two later, which is
the limit `StorageDriver` has no cross-process seam to beat. A server without the route is asked
on a timer instead, exactly as before.

**Not built.** The transient channel. Model output deltas do not appear — they are transient
and never enter the log, so there is nothing across a process boundary to read. A run's steps
show up as they are recorded; the tokens inside one do not.

The dev tools server now writes two ways. `POST /conversations/:id/messages` appends a message
and starts a run, so you can say something to a conversation and watch the answer; given a
`fork` in the body it calls `createBranch` instead, so a reply can answer an earlier node
rather than the head; `GET /runs/:id/suspended` and `POST /runs/:id/resume` are a third —
reading what a run is waiting on, and submitting a client's answer to it through `resumeTurn`.
All three write routes need an injected `host` and answer 501 without one, the same as
`/replay`. The UI's end of every one of them is built: a composer on the conversation screen,
refused cleanly when the head moved while you typed; a sidebar field that opens a
not-yet-existing id so the first message is what creates it; a "reply here" button on any row
that starts a fork the composer carries through; and, on the run tab in the rail, a form for
answering a suspension the moment one is found. Moving the head on its own — a rewind with no
new message — is still `examples/chat`, not this server. The chat lens is built too: a header
toggle folds the path on screen into plain turns, reading `ConversationTreeView` the same as
the tree it already fetched. "The web UI is the development client" below is the design all of
this follows. Note the sharp edge writing still buys, stated plainly under "The dev tools
server is a host":
opening a writer fences whoever held one, so sending a message to a conversation a running
application owns will break that application's next write. Promote-to-case
and annotate are unwired — `captureCase` and the eval store's score-row path exist and this
package never calls them. The experiment and dataset views have no reader. The deviations
timeline has no reader. No skill ships beside the bin yet. Each is a real gap, not a nuance —
see "Still to decide" for what would close it.

The Cost row of the table below promises more than the UI shows: sub-runs are not nested inside
their parent. `runCost` answers for one run and deliberately does not follow its children, and
`CostReport` carries totals with no per-run breakdown, so nesting needs either a request per
child run or a wider report. The rail shows what the run in hand spent and says nothing about
the compactions and judges underneath it.

## One surface, three consumers

The dev tools are one set of functions with two thin skins and three users:

```
                 packages/devtools  (the functions)
                    │           │
           HTTP server         `whorl` CLI (JSON out)
                    │           │        │
                 web UI      a person   a coding agent
```

**The web UI and the CLI never implement a query or a verb themselves. Both call the same
functions.** The alternative — a CLI that folds the log its own way for terminal output —
is how the run view and the run command come to disagree about what a run cost, and the
disagreement is discovered by whoever trusted the wrong one. Consistency here comes from
sharing code, not from discipline.

**The CLI does not go through the server.** It links the same library and opens the
database itself, because the CLI's first user is a coding agent working in a repo, and a
tool that answers "what failed yesterday" only when a daemon happens to be running is a
tool the agent works around rather than with. The server exists for the things a library
call cannot be: a URL the browser loads, and a live stream.

**One package, `@rharvey/whorl-devtools`, holding the functions, the server, and the
`whorl` bin.** The same reasoning `packages/conversation` recorded: splitting code that
only ever ships together doubles the scaffolding and buys nothing. The server is
`node:http` like `packages/http`, and the bin needs the functions, so the package adds no
runtime dependency. The web UI is the exception and lives apart, because it is the first
thing in the repository with a different toolchain — a bundler, a framework, its own
lockfile weight — and none of that belongs in a package other code imports. The server
serves the UI's built files from a directory and knows nothing else about it.

## Mostly a reader

The log-first topology means almost every screen and every command is a projection that
already exists. The dev tools layer is wiring, and it is worth tabulating that claim so
the exceptions stand out:

| Question                                | Existing machinery                                                          |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Which tenants, conversations, runs?     | `listTenants`, `listConversations`, `listStreams` on the driver             |
| What does this conversation look like?  | The tree fold `packages/conversation` already uses for a cold reader        |
| What happened in this run?              | A fold over the run stream — steps, model calls, tool calls, outcomes       |
| What did the model actually see?        | `context.assembled`, rebuilt through `replay` and checked by `renderedHash` |
| What did it cost?                       | The metrics store, `metrics-and-cost.md`                                    |
| How did this run score?                 | The eval store's score rows, mode 0                                         |
| How did the replay differ?              | Mode 1's divergence comparison over the two logs                            |
| What is in this dataset, experiment?    | The dataset and experiment stores                                           |
| Is any run stalled? Suspension expired? | `findStalledRuns`, `findExpiredSuspensions` — queries, not state            |
| Is a projection holding a deletion?     | `listCheckpoints` and `readerLag`                                           |
| What broke that never became an event?  | The fault channel's shipped JSONL destination, read back as a file          |

Two rows deserve a sentence each. The trace view reads the durable log in the shape
diagnostics produces — one run, in order, with timings — but not through the diagnostics
package, because diagnostics strips content and the whole point of this view is showing
it. The stripping rule is about destinations the framework knows nothing about; this
destination is the operator's own screen, and the argument for that is below. And the
fault row is honest about a limit: faults have no store by design, so the dev tools can
only show the ones a destination kept. The shipped destination writes a rotating file of
JSON lines, and reading that file back is as far as this goes.

**What the dev tools write durably, they write through machinery other documents already
govern.** A replay is a mode 1 replay. A promoted case goes through capture into the
dataset store. An experiment is an experiment. A human's judgment lands as a score row in
the eval store, the same row a scorer writes. The one genuinely new kind of state —
bookmarks, saved views, a starred run — goes in the dev tools' own file, because nothing
else will ever read it and a star is not a fact about a conversation.

## A second server, not more routes on `packages/http`

`packages/http` is the runtime surface. It serves the least-trusted consumer, which is why
`revealTags` exists, and its eight routes are shaped around what a chat client may do.
The dev tools surface reads everything, replays production traffic, and spends money on
model calls. Those are different trust levels with different audiences, and putting them
behind one listener means the runtime routes grow operator authentication they otherwise
never need, and every review of the client surface has to re-establish that the admin
routes are really fenced off. Two servers, and a host that wants both runs both.

**The server binds loopback by default.** It is a development tool showing unredacted
content, and the default should require a deliberate act to change. What stands in front
of it when someone does — a proxy, a tunnel, a VPN — is the host's business, and the one
thing this document commits to is that the server itself never grows a user system.

**Content shows, and that is the deliberate opposite of the diagnostics rule.**
Diagnostics forwards shape and never content because its destination is a host-supplied
interface that usually sends data to another company's machine. The dev tools' destination
is the operator's own screen, on their own machine, reading their own database — the same
person who could open the SQLite file directly. There is no third party in that path to
protect the content from. What still holds without any help from this layer: a secret was
tombstoned at emit and never reached the log, so no reader here can show what was never
written. The dev tools are a new raw-log consumer and take the same review metrics and
diagnostics took; they resolve content on purpose, and the review is where that is looked
at rather than waved through.

## The dev tools server is a host

Interactive mode — type at your agent, watch it stream, rewind, fork — is not a special
capability. It is what `examples/chat` already is, behind a browser instead of a terminal.
So the server does it the way any host does: it opens conversations with its own writer,
registers the tools the host under development declares, declares the slots, runs the
turn, and sweeps its own suspensions. **Being an ordinary host is the design, not a
shortcut**, because every capability the framework has — suspension, compaction, slot
writes, the proposal hook — arrives in the dev tools for free the day it exists, instead
of each needing a dev tools twin.

Rewind and fork on a conversation the dev tools host are the tree's own commands, carrying
`expectedHeadNodeId` like every other caller, with `branch.created` reasons `edit`,
`regenerate`, `retry`, and `fork` already in the vocabulary. Nothing new is recorded;
audit reads a dev tools fork the way it reads any fork.

**The one hard rule: the dev tools never open a writer on another host's live
conversation.** The epoch fence makes a second writer on a live stream a fencing of the
first — the application's next user message would throw. So everything the dev tools do
to somebody else's data is reading, and everything they run lives in conversations they
created. The seam that makes this workable instead of limiting is the eval harness:
"try something against this production run" is capture, a case, and a replay — new
streams, the dev tools' own writers, the source untouched.

The rule is a rule and not a guard: `POST /conversations/:id/messages` will happily open a
writer on any conversation you name, and fence whoever held one. Nothing checks, because
nothing can — a second process holding a writer leaves no mark to look for. So the route is
for the local loop, where `whorl-serve` is the only thing writing. Point it at an
application's live database and send a message and you have broken that application, exactly
as this section says you would.

## The web UI is the development client

The section above says the server is an ordinary host. This section says what that is for:
while you are building an agent, the UI is the client. You do not write a chat loop, a
readline prompt, or a `main` that says something and prints the answer — you hand
`whorl-serve` your host options and do the talking in the browser, on the same screen that
shows what the talking recorded.

**Low level is the point, not a limitation.** A chat product hides the machinery; this
client is the machinery, on screen. A message you type is an ordinary `appendMessage`
against the head you can see, the answer is `runTurn`'s events arriving in the stream you
are watching, and the UI learns about its own writes the way every other reader does — by
reading. There is no private channel between the composer and the screen, so what you watch
while you chat is the record itself, never a rendering that could disagree with it. That is
the framework's central claim, demonstrated on every message.

What you type is attributed like anything else: the writes carry the dev tools' own stable
pseudonym as principal, so audit reads a message typed here the way it reads one from any
client — and to the same name tomorrow.

Four verbs make the UI a client. Two are built.

**Say something — built.** The composer, over the send route: the live screen means the
answer arrives without being asked for, refused cleanly with a 409 when the head moved while
you typed. The sidebar carries a field that names a conversation id and opens it whether or
not it exists yet — `openConversation` folds a stream nobody has written to into an empty
tree rather than an error, so the id is real the moment the composer's first send lands.
Nothing is written by opening the screen; only sending creates the conversation.

**A chat lens — built.** A header toggle next to the lens bar. It is a reading mode and not
one more lens: a lens dims rows without changing what they are, and this one replaces the row
rendering outright, folding the path already fetched for the tree into plain turns — who said
what, in order, tool turns called out rather than hidden. Flip to it to read; flip back to
`EventStream` to see what a transcript leaves out — the runs, the timings, the forks not
taken.

**Reply from an earlier event — built.** Select any message's row, and its rail carries a
"reply here" button: send from there and the message answers that node instead of the head.
`sendMessage`'s input takes an optional `fork: { fromNodeId, reason }`; when it is present the
same function calls `ConversationWriter.createBranch` instead of `appendMessage` —
`fromNodeId` names the older node to cut the branch at, `expectedHeadNodeId` still guards the
live head exactly as an ordinary send does, and `reason` is always `'fork'` here: "a
deliberate second line of conversation from an earlier point," already in the vocabulary.
`branch.created` and the new message land in one flush, the same as every other fork this
system writes. The composer shows what it is replying to and sends the fork on submit; a
cancel button drops back to an ordinary send under the head. This is what makes the stream
screen the low-level client — a chat skin hides the tree, and this is built on the screen
that shows it.

**Answer a suspended run — built.** A run waiting on a client-side tool used to show up only
as a warning in the health strip, with nothing to do about it but read it. The run tab in the
rail now checks `GET /runs/:id/suspended` whenever it is open; `suspendedCall` behind that
route runs the same `reconcile` fold `resumeTurn` itself runs before it will act, so a paused
run is found here the same way a resume attempt would find it, not a second guess at the
answer. When it finds one it shows the tool's name and its recorded arguments — summarized the
way every other content in this package is, so a secret dropped at emit stays dropped — and a
small form to type the result. Submitting posts to `POST /runs/:id/resume`, which calls
`resumeSuspendedCall`, a `packages/devtools` wrapper that awaits `resumeTurn` fully rather than
firing and forgetting it the way an ordinary send does: `resumeTurn` validates the submission
against the log — a stale `toolCallId`, an expired suspension, a run that was never paused —
before it writes anything, and none of that produces an event, so the caller has to see the
typed refusal directly rather than lose it. The developer answering as the tool is not a
simulation mode — it is what a client-side tool is, with the developer as the client.

None of this bends the rules above. The hard rule stands: these writes belong in
conversations this server hosts, and pointing the composer at a live application's database
fences that application, exactly as the previous section says. Nothing permanent is needed:
every verb is a command or a run the taxonomy already records, which is why the table in
"Nothing here needs a new permanent field" does not grow a row. And everything typed here is
evented like everything else, so a morning of chatting at your agent reads back the same way
an agent's overnight investigation does.

## Trying things

Every verb the dev tools expose already exists, and the safety story is the eval
harness's, restated here because it is the reason handing this surface to a coding agent
is sane:

- **Edit a prompt and rerun** is a mode 1 replay under a variant whose delta is the
  prompt. The recorded run is never modified; the output is a new run to diff against it.
  In the UI this is a text editor over the recorded system prompt and a run button. In the
  CLI it is one command taking a run id and a delta.
- **An effectful tool never runs live under replay** — a fact about control flow, not a
  configuration the agent could get wrong. The fulfiller path returns before the line that
  calls a handler.
- **An experiment cannot be declared without a spend ceiling.** The declaration does not
  parse without one, so "the agent burned the budget overnight" is bounded by a number a
  person wrote down.
- **Everything the dev tools run is evented like anything else**, so an agent's overnight
  investigation is itself a set of runs you can read in the morning with the same trace
  view — the reviewer is auditable by the tools it used.

Two verbs are curation rather than execution. **Promote to case** takes the run on screen
into a dataset through capture, which is what turns curation from a chore into a button on
the thing you were already looking at. **Annotate** records a person's judgment of a run
as a score row through the same store mode 0 writes, so human labels and scorer output
land in one place and can be compared — what identifies the scorer as a person is left
open below.

## Live things

**A live token stream exists only for runs the dev tools server itself hosts.** Transient
events never enter the log, and the writer's `sink` is the only place they pass —
`diagnostics.md` holds that argument. In-process, the dev tools claim a sink and the
`tee` helper composes theirs with whatever the host already had. Across a process
boundary there is nothing to subscribe to, so a run hosted elsewhere shows its durable
events and the view says so instead of pretending. This is a fact about the design, not a
gap in this layer, and the honest label is cheaper than the alternative anyone will
eventually ask for — a transient relay — which sits in "Still to decide."

**Durable tailing is the hub in-process and polling across processes.** The server pushes
new events to the browser over SSE, the shape `packages/http` already uses. Where the dev
tools share a process with the writer, the stream hub feeds that. Where they read another
process's database, the server asks the driver again on an interval, because the driver
has no cross-process notification seam and growing one for a development tool is the tail
wagging the dog. Polling a local SQLite file is cheap enough to be the permanent answer
until proven otherwise.

## The CLI is for agents first

A coding agent driving `whorl` to review the agent you are building is the second user
this surface exists for, and three decisions make a CLI an agent can actually drive:

**The CLI prints JSON and nothing else. Prettiness belongs to the web UI.** A `--json`
flag beside a human format is two renderings of one answer, and they drift — a field added
to one and forgotten in the other is a bug report from whichever reader got the stale
side. The primary reader here is a program; a person who wants tables has the web UI one
command away, and a person at a terminal has `jq`. The objects printed are the same
objects the server returns, field for field, because both are the library's return values.

**Every output carries the ids the next command takes.** A listing of failed runs carries
run ids a replay accepts; a replay result carries the eval run id a compare accepts; a
compare names the step where the logs diverged. The review loop is then a pipeline rather
than a scavenger hunt, which is precisely the difference between a tool an agent uses
well and one it uses wastefully.

**Exit codes carry the answer, in `grep`'s convention.** Zero: the command ran and the
answer is clean — the verification matched, the comparison found no divergence. One: the
command ran and the answer is not clean. Two: the command could not run. An agent or a CI
step then gates on a check without parsing anything, and "the replay diverged" is
distinguishable from "the database path was wrong" without reading prose. `whorl runs
suspended <runId>` follows the same convention on the read side of "answer a suspended run"
above: 0 with a null `call` means nothing is waiting, 1 with a `call` means something is —
"is this agent stuck" for an overnight review loop, the same question the rail's warning
answers for a person watching live. Submitting the answer itself stays UI-only for now: it is
a form, not a query, and no agent loop has asked for it yet.

**A skill ships beside the bin.** A short instructions file teaching the loop — list
recent failures, cluster them, pick a case, state a hypothesis as a variant, replay,
compare, report — so "review my agent" is a one-line prompt to a coding agent rather than
an afternoon of teaching it the command tree. It lives in the package next to the bin it
documents, and it is documentation, so nothing depends on it.

## What the web UI shows

The views, each named with the reader it folds and the one check that makes it more than a
pretty printer. The UI's layout is its own business; this table is the design commitment:

| View                | Folds                                          | The check it can show                                             |
| ------------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Conversation tree   | The conversation fold                          | Branch reasons; which path is live; what a fork abandoned         |
| Run trace           | The run stream, in order, with timings         | Where the time went, per step, per call                           |
| Context inspector   | `context.assembled` through `replay`           | The rebuild's hash equals `renderedHash` — shown, not assumed     |
| Deviations timeline | `deviations[]` across a conversation's runs    | When truncation started biting; when a slot drifted               |
| Cost                | The metrics store, nested by `parentRunId`     | Sub-runs — compactions, judges — visible inside their parent      |
| Divergence diff     | Source and replay logs side by side            | First departure highlighted; match tier on every answered call    |
| Experiment          | The experiment store's distributions           | Spend against the ceiling; distributions, with no winner declared |
| Dataset             | The dataset store                              | Membership by version; what an erasure sweep removed              |
| Health              | `readerLag`, checkpoints, stalled runs, faults | What is quietly holding a deletion; what died without an event    |

The Health row is the one the UI answers differently from how it reads, and the paragraph under
"Where this stands" says why: no screen, a warning strip on the conversation instead, and the
faults column not shipped at all.

The context inspector is the view worth building first, because it is the one no amount of
provider dashboarding can offer: the exact bytes the model saw at any step, rebuilt from
the record, with the hash check on screen saying the rebuild is real. The caveat
`implementation-plan.md` already records applies here and the view states it: a
slot-bearing payload rebuilds fully only for a host holding its resolvers, because a `ref`
member's record is its pin, not its text.

## Nothing here needs a new permanent field

The ordering rule in `implementation-plan.md`: permanent fields go in early, readers can
trail. The dev tools are the reading kind, and per input rather than asserted:

| Need                       | Why nothing permanent is needed                                                        |
| -------------------------- | -------------------------------------------------------------------------------------- |
| Every view above           | Reads events and store rows already written for other reasons                          |
| Replay, cases, experiments | Write through the eval harness, whose shapes its document already fixed                |
| Human annotations          | Score rows in the eval store, the mode 0 path                                          |
| Rewind and fork            | The tree's existing commands and existing reason vocabulary                            |
| Live tail                  | Transient by design; never was permanent                                               |
| Bookmarks, saved views     | The dev tools' own file; not facts about a conversation                                |
| The API itself             | Versioned software, changeable until published — events are forever, endpoints are not |

That last row is the inversion worth stating plainly: everything hard about this surface
was paid for when the events were designed. The dev tools can be rewritten wholesale
without a migration, because nothing in the permanent record knows they exist.

## Still to decide

**Reading a database another process is writing.** The CLI and a standalone server open
the database directly, and the interesting case is doing that while the application
process holds writers on it. SQLite has answers here and the driver contract currently
says nothing about cross-process readers — the conformance kit exercises crashes, not
concurrent processes. Until it does, the supported arrangements are the in-process mount
and a database nothing live is writing, which covers the development loop this document is
for. **The deferral ends with the first host that wants dev tools pointed at a running
application's database**, which is when someone can say whether the answer is a driver
contract clause or a read-only replica.

**What identifies a human annotator in a score row.** A person's judgment writes through
the same store a scorer writes, and something has to say which rows a person wrote and
who — a scorer name by convention, or a field of its own. This is the same shape as the
eval document's open question about telling `simulate` apart in `fulfilledBy`, and picks
badly before a real annotation screen exists. **The deferral ends with building the
annotation view.**

**A transient relay.** Someone will eventually want live tokens from a run hosted in
another process, which means a host-side forwarder from its writer sink to the dev tools
server. It is deliberately not designed here — it is a wire protocol for data the log
deliberately never holds, and the label "durable events only" costs nothing until a real
session shows it is not enough. **The deferral ends with a real debugging session that
needed the tokens live and did not have them.**

**Auth beyond loopback.** The server never grows a user system; what it might grow is a
single shared token for the tunnel case, so a port forward is not an open door. **The
deferral ends with the first deployment of the dev tools anywhere but a developer's own
machine.**

**Whether the CLI hosts interactive chat.** The server hosts interactive conversations;
the CLI today only reads and replays. A terminal chat exists in `examples/chat`, and
whether the bin should absorb it is a question about who uses a terminal chat once the
web UI exists. **The deferral ends with somebody reaching for it** — the cost of waiting
is zero, because the library call it would wrap already exists.
