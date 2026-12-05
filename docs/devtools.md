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
while you build an agent, the web UI is your client. You hand `whorl-dev` your agent's
configuration and do the talking in the browser, on the same screen that shows every
event the talking writes.

Two safety rules frame everything. The dev tools never open a writer on a conversation a
live application owns, because the new writer would take over and break that
application's next write. And trying things against production traffic goes through the
eval harness, capture, case, replay, so the source is never touched.

## Where this stands

**Built.** The library, the server, and the CLI cover every reading view listed in
[`devtools-web-ui.md`](./devtools-web-ui.md#what-the-web-ui-shows) except the deviations timeline: tenants, conversations, the tree, runs, the context
inspector (`verifyRun`, with a three-way `clean`/`diverged`/`incomplete` status instead
of one collapsed boolean), cost at both scopes, scoring over recorded runs, and health
(reader lag, stalled runs, expired suspensions). Replay and the divergence comparison are
wired into both skins, including a one-delta `editPrompt` shortcut. `whorl-dev` is a
standalone command that boots the server against a real database and the built UI. With
no `--ui` flag and no `uiDir` in its config, it looks for the
`@rrharvey/whorl-devtools-ui` package beside its own package, then among the
dependencies of the project its config file sits in. The second place is where pnpm puts
the UI package when a host installs both. `whorl-dev` ships with no host by default, and a `--host-module <path>` flag imports a caller's own
`HostOptions`, so verify and replay work without writing code. `whorl-dev` checks a
config file and a host module when it loads them, and stops on any field it would not
use. The command was called `whorl-serve` before 1.0.0.

The web UI (Vite and SolidJS) is one screen with four levels of detail. It opens on the
conversation as a chat. A tool call, a run or a fork opens in place. A side panel shows
one selected thing in full. The recorded event stream is the last level, with view
filters over its rows and a keyboard cursor. A run's whole story, how it ended, whether
its context still rebuilds to the same bytes, what it scored and cost, is the side panel
for that run. [`devtools-web-ui.md`](./devtools-web-ui.md) covers the levels. The
screen is live: it watches the conversation and folds arriving events into what is shown,
so the cursor and the open panel survive a run writing underneath them. The update pushed
over the held-open connection says only "something changed," and the screen re-asks for
the timeline, so the live view and the reloaded view are one fold that cannot drift.

A tool call shows as what the harness saw of it: its arguments, the result the model
read, and how long it took. What the handler did inside, such as calling a paid service,
is not in the log. A host that keeps its own records of that work hands them to the dev
tools through a provider, and the screen draws them under the tool call they belong to.
[Host records beside a run](#host-records-beside-a-run) covers how. A message that only
calls a tool shows as its tool calls alone, since it has no text.

Health has no screen of its own, and is not going to get one in this shape:
`healthReport` answers for one conversation, so "is anything anywhere stuck" is not a
question it can be asked. What it knows shows as a warning strip at the top of the
conversation screen, drawn only when something is wrong: a suspension past its deadline,
a run whose last record leaves a model call open, a projection that has not caught up.
None of the three is in the log, because none is something the framework saw happen. A
deadline passing is not an event.

`healthReport` reports lag only for a reader that has saved a place on the conversation's
stream. A reader that never saved one would show the whole length of the stream as lag,
and that reads as a reader that fell behind when nothing ever ran it. We dropped the
fixed list of reader names for that reason. A host that expects certain readers names them
in `readers`, on `healthReport` or on the server's options. A named reader with no saved
place then shows as "not started" in the strip, separate from "behind".

**The honest gaps.** Model output deltas do not appear for runs hosted elsewhere, because
transient events never cross a process boundary
([#34](https://github.com/rrharvey/whorl/issues/34)). The deviations, experiment and
dataset views have no reader, and promote-to-case and annotate are unwired ([#72](https://github.com/rrharvey/whorl/issues/72)). The fault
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

| Question                                | Existing machinery                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Which tenants, conversations, runs?     | `listTenants`, `listConversations`, `listStreams` on the driver, with a label and a last-activity time added here |
| What does this conversation look like?  | The tree fold `packages/conversation` already uses                                                                |
| What happened in this run?              | A fold over the run stream: steps, model calls, tool calls, outcomes                                              |
| What did the model actually see?        | `context.assembled`, rebuilt through `replay`, checked by `renderedHash`                                          |
| What did it cost?                       | The metrics store ([`metrics.md`](./metrics.md))                                                                  |
| How did this run score?                 | The eval store's score rows                                                                                       |
| How did the replay differ?              | The divergence comparison over the two logs                                                                       |
| What is in this dataset, experiment?    | The dataset and experiment stores                                                                                 |
| Is any run stalled? Suspension expired? | `findStalledRuns`, `findExpiredSuspensions` — queries, never state                                                |
| Is a projection holding a deletion?     | `listCheckpoints` and `readerLag`                                                                                 |
| What broke that never became an event?  | The fault channel's shipped file destination, read back                                                           |

`listRuns` reads each run's `run.started`, so a run listing carries the kind of work and,
when the host named one, the agent that ran. The web UI shows the agent beside the kind of
work on `run.started`, and the name on a `conversation.agent.bound` event
([`serving-several-agents.md`](./serving-several-agents.md)).

What the dev tools write durably, they write through machinery other pages already
govern: a replay is a replay, a promoted case goes through capture, a human's judgment
lands as a score row. The one genuinely new kind of state, bookmarks and saved views,
goes in the dev tools' own file, because a star is not a fact about a conversation.

## Naming a tenant

A tenant id is a stand-in the host issued, and whorl cannot say who it stands for. So a
listing of tenants is a listing of ids until the host says otherwise. A host that can name
its tenants passes `labelTenant` to `createDevtoolsServer`, a function from a tenant id to
a name or `undefined`, and `listTenants` puts the answer beside the id. The web UI's tenant
picker shows "Acme Corp · ten_1" for a labeled tenant and the id alone for the rest.

Each tenant also carries when it was last active, read from its most recently active
conversation, and each conversation carries when it last changed and the first line of its
first user message. The devtools library adds both on top of the driver's id lists, since
a driver's `created` and `updated` are ordering ticks and never wall-clock times. The
`whorl tenants` and `whorl conversations list` commands print the same fields.

A request that names no tenant gets the database's only tenant. When the database holds
none, or more than one, the server answers 400 with `code` set to `no-tenants` or
`ambiguous-tenant`. Passing `?tenant=` fixes both, so a script can read the code and
retry with a tenant named.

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
local loop, where `whorl-dev` is the only thing writing.

## Host records beside a run

Whorl hands every tool its run id and its tool call id. A host that records a tool's own
work, such as a weather tool's call to a paid forecast API, keys its table on those ids.
So the join between the run and the host's rows already exists. The dev tools take an
optional `hostRecords` provider that asks for those rows by run. `createDevtoolsServer`
and `runCli` take it as an option, and `whorl-dev` takes it from its config file:

```ts
hostRecords?: (scope: ConversationScope, runIds: readonly RunId[]) => Promise<readonly HostRecord[]>
```

A host with no table of its own passes `hostRecorder` instead, a recorder its tools write
to. `whorl-dev` and `whorl --config` give a recorder with no store the SQLite store in
their database, and read its rows when no `hostRecords` is given.
[`host-records.md`](./host-records.md) describes the recorder.

A `HostRecord` carries the host's own id, a start time on the same clock as an event's
`ts`, an optional end time, its run id, an optional tool call id, a short `kind` such as
`model` or `search`, a one-line `label`, and optionally an outcome, a cost in US dollars,
a few named facts, and a payload shown as JSON. A record can also name the step it was
made in (`stepIndex`), the token counts of a model call the host made (`modelUsage`), and
quantities of named meters such as one paid search query (`spend`). Those last two are
facts. `priceHostRecord` in `whorl-metrics` prices them with the price sheet, as
[`metrics.md`](./metrics.md) describes.

This reversed an earlier decision. The dev tools used to leave a host's records to the
host's own screen. That meant a host script printing JSON was the only way to read them
beside a run, and a coding agent reading `whorl runs trace` never saw them. The host still
owns the records and their schema. Whorl only asks for them by run and lays them out.

**A record need not name a tool call.** A host that checks each reply with a model call
of its own has no tool call to key it on. It records the run and leaves the call out. The
screen lists such a record in its run's card, and the event stream places it under the
last event its run wrote before the record started.

**A record is never an event.** An event's `seq` is unique only within its own stream, and
the screen's folds and keyboard cursor run over events. So a record keeps its own id,
attaches to its run and tool call, and never enters a fold. The counts that come from
the log read the same with or without a provider. A run's cost and time take the records
in, through the run report ([`run-report.md`](./run-report.md)).

**The provider is a reader.** It must not write, and the dev tools never call it with a
writer open on its behalf. `GET /runs/:id/host-records` asks for the run and every run
beneath it, following `parentRunId` down. `GET /conversations/:id/host-records` asks once
for every run in the conversation. Both answer with an empty list when no provider was
given. The screen uses neither. It reads the records from the run reports the timeline
carries. `whorl runs trace` and `GET /runs/:id/trace` both
add a `hostRecords` array beside `entries`, filled the same way as the run route.

**A record still running catches up late.** The live screen asks for the timeline again
only when a whorl event arrives, and asks for the host's records at the same moment. A
record that was still running at that ask shows its ending on the next tool or run event.
At the latest, that is when the tool call it was made in completes. We accepted that
delay. A reader looking at a tool's work is usually waiting on the call to finish anyway,
and a poll of its own would ask the host's database every second for nothing new.

**A renderer can come without a host.** The context check on `/verify` needs only the
renderer. A server given `host` also sends, resumes and replays, and each of those opens a
writer. So a host reading a log another process serves passes `renderer` alone and gets
the check with no way to write. `runCli` takes `renderer` the same way for `verify`. When
both are given, `renderer` wins.

## The web UI

The web UI, what it shows, and how it acts as your agent's client are on
[`devtools-web-ui.md`](./devtools-web-ui.md). The side panel, which shows one model call,
tool call or run in full, is on [`devtools-inspector.md`](./devtools-inspector.md).

## The CLI is for agents first

Three decisions make a CLI a coding agent can drive:

- **It prints JSON and nothing else.** A `--json` flag beside a human format is two
  renderings of one answer, and they drift. The primary reader is a program. A person
  who wants tables has the web UI, and a person at a terminal has `jq`. The objects
  printed are the same objects the server returns, field for field.
- **Every output carries the ids the next command takes.** A listing of failed runs
  carries run ids a replay accepts. A replay result carries the eval run id a compare
  accepts. A compare names the step where the logs diverged. A runs listing names each
  run's kind. The review loop is a pipeline, never a scavenger hunt.
- **Exit codes carry the answer, in `grep`'s convention.** Zero: ran, and the answer is
  clean. One: ran, and it is not (the replay diverged, a run is suspended). Two: could
  not run. A CI step gates on a check without parsing prose.

**A host can point the CLI at its own log.** The `whorl` bin opens a SQLite file. A host
whose log is in Postgres writes a few-line bin that calls `runCli` with `openDriver`,
which may return a promise, and opens its `PostgresDriver` there. The devtools package
then needs no Postgres client of its own. A driver that fails to open exits 2 with the
reason, like any command that could not run. The same bin is where a host passes its
price sheet, its scorers, its renderer for `verify`, and its host records provider.

**`whorl runs report` prints one turn's time and full cost.** `whorl conversations report`
adds up a whole conversation the same way. `--config` reads the file
`whorl-dev --config` reads, for the price sheet, the host records and the database.
[`run-report.md`](./run-report.md) describes the report and the flag.

No review skill ships beside the bin
([#73](https://github.com/rrharvey/whorl/issues/73)).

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
- Request diff in the CLI ([#144](https://github.com/rrharvey/whorl/issues/144))
