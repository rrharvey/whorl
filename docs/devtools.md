# Dev tools

The dev tools are where a person, or a coding agent working on their behalf, reads what
the framework recorded and tries things against it. One package,
`@rrharvey/whorl-devtools`, holds a function library and two thin skins over it: an HTTP
server that feeds the web UI (`@rrharvey/whorl-devtools-ui`), and a `whorl` CLI that
prints JSON for coding agents. Neither skin implements a query of its own. Both call the
same functions, so the web view and the CLI can never disagree about what a run cost.

Almost everything here is a reader. The projections and stores already hold every answer,
which conversations exist, what a run did, what it cost, how it scored, and the dev tools
are wiring over them. The one deep check they surface is the context inspector: rebuild
the exact bytes the model saw at any step and show the hash comparison on screen.

The server is also an ordinary whorl host, and that is the design, never a shortcut:
while you build an agent, the web UI is your client. You hand `whorl-serve` your agent's
configuration and do the talking in the browser, on the same screen that shows every
event the talking writes.

Two safety rules frame everything. The dev tools never open a writer on a conversation a
live application owns, because the new writer would take over and break that
application's next write. And trying things against production traffic goes through the
eval harness, capture, case, replay, so the source is never touched.

## Where this stands

**Built.** The library, the server, and the CLI cover every reading view named below
except the deviations timeline: tenants, conversations, the tree, runs, the context
inspector (`verifyRun`, with a three-way `clean`/`diverged`/`incomplete` status instead
of one collapsed boolean), cost at both scopes, scoring over recorded runs, and health
(reader lag, stalled runs, expired suspensions). Replay and the divergence comparison are
wired into both skins, including a one-delta `editPrompt` shortcut. `whorl-serve` is a
standalone command that boots the server against a real database and the built UI. With
no `--ui` flag and no `uiDir` in its config, it looks for the
`@rrharvey/whorl-devtools-ui` package beside its own package, then among the
dependencies of the project its config file sits in. The second place is where pnpm puts
the UI package when a host installs both. `whorl-serve` ships with no host by default, and a `--host-module <path>` flag imports a caller's own
`HostOptions`, so verify and replay work without writing code.

The web UI (Vite and SolidJS) is one screen: the conversation's recorded event stream,
with a side panel showing the world as it stood at the selected event, view filters over
the rows, and a keyboard cursor. A run's whole story, how it ended, whether its context
still rebuilds to the same bytes, what it scored and cost, is one tab in that panel. The
screen is live: it watches the conversation and folds arriving events into what is shown,
so the cursor and the open panel survive a run writing underneath them. The update pushed
over the held-open connection says only "something changed," and the screen re-asks for
the timeline, so the live view and the reloaded view are one fold that cannot drift.

A tool's own model call, and a call a host made outside any turn, run in a run of their
own and read nothing from the conversation. For an event in such a run, the Context tab
shows the request body that was recorded in place of the conversation. Once the
response in the same step is written, the tab shows the response body under it, and the
line naming the call adds its purpose when the caller gave one. The tab fetches a body
kept as a blob from `GET /conversations/{id}/blob`, which serves the bytes of one blob by
the uri a record carries and nothing else. Images in the body are drawn below the text,
so a reader can check what a model was given. A message that only calls a tool shows its
calls in that tab, since it has no text. The Details tab of a `tool.call.completed` shows
the tool's `detail` the same way, marked as something the model never read.

Health has no screen of its own, and is not going to get one in this shape:
`healthReport` answers for one conversation, so "is anything anywhere stuck" is not a
question it can be asked. What it knows shows as a warning strip at the top of the
conversation screen, drawn only when something is wrong: a suspension past its deadline,
a run whose last record leaves a model call open, a projection that has not caught up.
None of the three is in the log, because none is something the framework saw happen. A
deadline passing is not an event.

**The honest gaps.** Model output deltas do not appear for runs hosted elsewhere, because
transient events never cross a process boundary
([#34](https://github.com/rrharvey/whorl/issues/34)). The cost view does not nest
sub-runs, the deviations, experiment and dataset views have no reader, and promote-to-case
and annotate are unwired ([#72](https://github.com/rrharvey/whorl/issues/72)). The fault
tail is withheld on purpose, because a fault record commonly names no conversation, so
showing every fault under one conversation's heading would be worse than showing none.

## One surface, three consumers

```
                 packages/devtools  (the functions)
                    │           │
           HTTP server         `whorl` CLI (JSON out)
                    │           │        │
                 web UI      a person   a coding agent
```

The CLI does not go through the server. It links the same library and opens the database
itself, because the CLI's first user is a coding agent working in a repo, and a tool that
answers "what failed yesterday" only when a daemon happens to be running is a tool the
agent works around. The server exists for the things a library call cannot be: a URL the
browser loads, and a live stream.

The web UI lives in its own package because it is the first thing in the repository with
a different toolchain, a bundler, a UI framework, its own lockfile weight, and none of
that belongs in a package other code imports. The server serves the UI's built files from
a directory and knows nothing else about it.

## Mostly a reader

| Question                                | Existing machinery                                                       |
| --------------------------------------- | ------------------------------------------------------------------------ |
| Which tenants, conversations, runs?     | `listTenants`, `listConversations`, `listStreams` on the driver          |
| What does this conversation look like?  | The tree fold `packages/conversation` already uses                       |
| What happened in this run?              | A fold over the run stream: steps, model calls, tool calls, outcomes     |
| What did the model actually see?        | `context.assembled`, rebuilt through `replay`, checked by `renderedHash` |
| What did a tool's model call see?       | `request` on the sub-run's `model.request.started`                       |
| What did it answer?                     | `response` on the same step's `model.response.completed`                 |
| What did it cost?                       | The metrics store ([`metrics.md`](./metrics.md))                         |
| How did this run score?                 | The eval store's score rows                                              |
| How did the replay differ?              | The divergence comparison over the two logs                              |
| What is in this dataset, experiment?    | The dataset and experiment stores                                        |
| Is any run stalled? Suspension expired? | `findStalledRuns`, `findExpiredSuspensions` — queries, never state       |
| Is a projection holding a deletion?     | `listCheckpoints` and `readerLag`                                        |
| What broke that never became an event?  | The fault channel's shipped file destination, read back                  |

What the dev tools write durably, they write through machinery other pages already
govern: a replay is a replay, a promoted case goes through capture, a human's judgment
lands as a score row. The one genuinely new kind of state, bookmarks and saved views,
goes in the dev tools' own file, because a star is not a fact about a conversation.

## A second server, never more routes on `packages/http`

`packages/http` serves the least-trusted consumer, which is why `revealTags` exists, and
its routes are shaped around what a chat client may do. The dev tools surface reads
everything, replays production traffic, and spends money on model calls. Those are
different trust levels with different audiences, and one listener would mean the runtime
routes grow operator authentication they never otherwise need. Two servers, and a host
that wants both runs both.

**The server binds loopback by default**, because it is a development tool showing
unredacted content, and changing that should take a deliberate act. What stands in front
of it when someone does, a proxy, a tunnel, a VPN, is the host's business. The server
itself never grows a user system.

**Content shows, and that is the deliberate opposite of the diagnostics rule.**
Diagnostics forwards shape and never content because its destination is usually another
company's machine. The dev tools' destination is the operator's own screen, reading their
own database, the same person who could open the SQLite file directly, so there is no
third party in the path to protect content from. What still holds with no help from this
layer: a secret was dropped at emit and never reached the log, so no reader here can show
what was never written. The dev tools are a raw-log consumer and take the same security
review metrics and diagnostics took.

## The dev tools server is a host

Interactive mode, type at your agent, watch it stream, rewind, fork, is what
`examples/chat` already is, behind a browser instead of a terminal. So the server does it
the way any host does: it opens conversations with its own writer, registers the tools
the host under development declares, runs the turn, and sweeps its own suspensions. Being
an ordinary host means every capability the framework gains, suspension, compaction, slot
writes, arrives in the dev tools for free the day it exists.

**The one hard rule: the dev tools never open a writer on another host's live
conversation.** Opening one takes over the writer slot, and the application's next user
message would be rejected. So everything the dev tools do to somebody else's data is
reading, and everything they run lives in conversations they created. "Try something
against this production run" is capture, a case, and a replay: new streams, the dev
tools' own writers, the source untouched.

The rule is a rule, never a guard. The send route will happily open a writer on any
conversation you name and displace whoever held one, and nothing checks, because nothing
can: a second process holding a writer leaves no mark to look for. The route is for the
local loop, where `whorl-serve` is the only thing writing.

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
wiring, per the gaps above.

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

## The CLI is for agents first

Three decisions make a CLI a coding agent can drive:

- **It prints JSON and nothing else.** A `--json` flag beside a human format is two
  renderings of one answer, and they drift. The primary reader is a program. A person
  who wants tables has the web UI, and a person at a terminal has `jq`. The objects
  printed are the same objects the server returns, field for field.
- **Every output carries the ids the next command takes.** A listing of failed runs
  carries run ids a replay accepts. A replay result carries the eval run id a compare
  accepts. A compare names the step where the logs diverged. A runs listing names each
  run's kind and the purpose its model call named, so background calls can be picked
  out without opening one. The review loop is a pipeline, never a scavenger hunt.
- **Exit codes carry the answer, in `grep`'s convention.** Zero: ran, and the answer is
  clean. One: ran, and it is not (the replay diverged, a run is suspended). Two: could
  not run. A CI step gates on a check without parsing prose.

**A host can point the CLI at its own log.** The `whorl` bin opens a SQLite file. A host
whose log is in Postgres writes a few-line bin that calls `runCli` with `openDriver`,
which may return a promise, and opens its `PostgresDriver` there. The devtools package
then needs no Postgres client of its own. A driver that fails to open exits 2 with the
reason, like any command that could not run. The same bin is where a host passes its
price sheet and scorers.

No review skill ships beside the bin
([#73](https://github.com/rrharvey/whorl/issues/73)).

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

The event stream draws a line down the left for each run, with a number where the run opens
and a smaller number where each of its steps opens. A tool's own model call is a run inside
the run that called the tool, and its events sit in the middle of its parent's. The stream
draws that inner run one lane further in and keeps the parent's line going beside it. Each
run opens once, on its first row, and closes once, on its last.

The context inspector is the view worth building first, because no provider dashboard can
offer it. It shows the exact bytes the model saw at any step, rebuilt from the record,
with the hash check on screen saying the rebuild is real. One stated caveat: a slot-bearing
payload rebuilds fully only for a host holding its resolvers, because a `ref` member's
record is its pin, never its text.

## Nothing here needs a new permanent field

Permanent fields go in early, and readers can trail. Every view reads events and rows
already written for other reasons. Replay, cases, and experiments write through the eval
harness. Annotations are score rows. Rewind and fork are the tree's existing commands.
The live tail was never permanent. Bookmarks go in the dev tools' own file. And the API itself is
versioned software, changeable until published, because events are forever and endpoints
are not. Everything hard about this surface was paid for when the events were designed,
so the dev tools can be rewritten wholesale without a migration.

## Open issues

- Reading a live database ([#32](https://github.com/rrharvey/whorl/issues/32))
- Human annotator identity ([#33](https://github.com/rrharvey/whorl/issues/33))
- Live token relay ([#34](https://github.com/rrharvey/whorl/issues/34))
- Auth beyond loopback ([#35](https://github.com/rrharvey/whorl/issues/35))
- Interactive chat in the CLI ([#36](https://github.com/rrharvey/whorl/issues/36))
- Missing dev tools views ([#72](https://github.com/rrharvey/whorl/issues/72))
- Review skill for the CLI ([#73](https://github.com/rrharvey/whorl/issues/73))
