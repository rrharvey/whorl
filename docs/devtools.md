# The dev tools

<!-- covers: packages/devtools/src/** packages/devtools/ui/src/** -->

The dev tools let you see everything Whorl recorded, and talk to your agent while you
build it. They come in one package, `@rharvey/whorl-devtools`, and you reach them three
ways:

- **The web UI**, started with `whorl-dev`. It is your agent's client while you develop.
  You type in the browser, and the answer arrives on the same screen that shows every
  [event](./glossary.md#event) the [turn](./glossary.md#turn) recorded.
- **The `whorl` CLI**, which prints JSON. It is built for coding agents that read your
  agent's runs: what failed, what it cost, what the model saw.
- **A function library**, which both of the above call. The web UI and the CLI never
  compute an answer of their own, so they cannot disagree about what a [run](./glossary.md#run) cost.

Almost everything here reads. The [log](./glossary.md#log) and the stores already hold every answer, and the
dev tools lay them out. The one deep check is the context rebuild: the dev tools rebuild
the exact request the model was sent at any step and compare its hash with the recorded
one.

Two safety rules matter. Looking never writes, but sending a message, archiving or deleting
takes over the [conversation](./glossary.md#conversation)'s [writer](./glossary.md#writer), so don't do those to a conversation a live
application is running. And trying a change against a recorded run always goes through a
replay, so the recorded run is never touched.

[`configuring-an-agent.md`](./configuring-an-agent.md#running-it-under-whorl-dev) shows
how to start `whorl-dev` with your agent. [`devtools-inspector.md`](./devtools-inspector.md)
covers the inspector, the column that shows every run, model call and tool call in full.

## Which tool answers which question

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

## The web UI

`whorl-dev` starts a server that holds your agent, opens your database, and serves the
web UI. The screen has three columns: your conversations, the conversation as a chat,
and the inspector. The inspector is always on screen and takes most of the width, so what
a run did is one click away from the chat. The conversations column folds to a thin strip
with «, and » brings it back.

Beside the database, `whorl-dev` keeps the secret key that hashes dropped secrets, in
`<database>.secret-key`. It generates the file on the first run. Keep it with the
database, because a lost key cannot be rebuilt and nobody can check old hashes without it.
[`secret-key.md`](./secret-key.md) explains.

To start a conversation, type an id under "New conversation" and press Start. With the
box left empty, Start makes up a name such as `amber-heron-4821`. Nothing is written
until you send the first message.

When the config holds [several agents](./serving-several-agents.md#several-agents-in-whorl-dev),
you pick one there too, and the conversation stays with that agent.

An id that already names a conversation gets a warning in place of a new screen, saying
whether that conversation is archived or deleted. "Open it" continues it. A deleted and
erased conversation's id can never start a new one: the database keeps a tombstone
there, and the first message is refused with that reason. A [tenant](./glossary.md#tenant)
never sees another tenant's conversation under the same id, because every record is
keyed by tenant as well as id.

| Part         | What it shows                                               | How you get there             |
| ------------ | ----------------------------------------------------------- | ----------------------------- |
| Chat         | Messages, tool calls as one-line cards, one line per run    | Opening a conversation        |
| In the chat  | A tool call's arguments and result, a message's full record | Clicking a card, or "inspect" |
| Inspector    | Every run as an outline of steps, tool calls and sections   | Always beside the chat        |
| Event stream | Every event, with one lane per run and each raw payload     | "Events" in the header        |

A run line, a tool card's "inspect" and a guardrail mark open the inspector down to their
row. On a narrow window the inspector fills the screen, and a "chat" button brings the
chat back.

The header shows what the whole conversation spent, across every
[branch](./glossary.md#branch). Clicking it opens the conversation row of the inspector,
with the cost run by run, and by model, tool and kind of
[host record](./glossary.md#host-record).

### Finding a conversation

The conversations column lists the [tenant](./glossary.md#tenant)'s conversations, most
recently active first. Each row names a conversation by the first line of its first user
message, with its last activity and its run and message counts.

- **Search** looks through the id and every user and assistant message on the
  conversation's live path, ignoring case. The server searches the whole tenant, so a
  match is found however old it is. The search goes out once you pause typing, or at once
  on Enter.
- **The window** picks "All" or "Last 30 days", by last activity. "All" is the default.
- **The agent**, when the config holds several, shows one agent's conversations.
- **Show archived** adds archived conversations to the list, each with an `archived`
  badge. They are hidden by default.
- **Show more** loads 50 more rows. The list starts at 50 and says how many matched, so
  nothing drops out of sight without a count.

The server reads every conversation in the tenant on each list, which stays quick for
hundreds of conversations.

### Archiving a conversation

The conversation header has an Archive button. An archived conversation leaves the list
until you tick "Show archived", and Unarchive brings it back. Nothing is lost, and the
conversation still works: a message you send to an archived conversation unarchives it,
the way a mail app does. The archive is an event on the conversation
([`conversation.md`](./conversation.md#archiving-a-conversation)), so the CLI sees it too.

### Deleting a conversation

Delete erases a conversation for good, with its runs, its [blobs](./glossary.md#blob) and
the host's records of it. Use it for a conversation you never want back, and Archive for
one you might.

- **Delete asks first.** The confirm names the conversation by its first line and says
  it cannot be undone.
- **The conversation is hidden at once.** It is marked deleted, which freezes it and
  keeps it out of every prompt and the list from then on.
- **It is erased once your readers catch up.** The server waits a few seconds for them.
  If one is still behind, the header says which, and "Finish erasing" tries again.
- **It waits for every reader your database has seen.** Unless you name `readers` in
  `createAgent`, a delete waits for each reader that has saved a place on any stream, so
  one you forgot to list still holds it up. A reader you have retired holds it up too,
  until you name the ones you still run. An empty list waits for none.
- **The host recorder's rows go too.** `whorl-dev` hands the recorder's `erase` to the
  destroy step.

[`deleting-a-conversation.md`](./deleting-a-conversation.md) explains the two steps.

### Talking to your agent

You do not write a chat loop. The web UI gives you four actions:

- **Say something.** A message you type is an ordinary message on the conversation. If
  the conversation moved while you typed, the send is refused and you try again.
- **Read the reply.** Replies show as Markdown. The UI never runs HTML from a reply, and
  links may point only at `http`, `https` or `mailto`. "Raw" shows the reply exactly as
  the model wrote it.
- **Reply from a past message.** "Reply here" starts a fork, a new branch from that
  message.
- **Answer a waiting tool.** A run that waits on a client-side tool shows the tool's
  arguments and a form. Your answer resumes the run, as the client would. A run that
  waits for [approval](./approving-tool-calls.md) shows Approve and Decline instead, with
  a box for the reason the model reads on a decline.

Each turn also checks your code. A [step settings function](./step-settings.md) or a
[resolver](./customizing-the-prompt.md#slot-members-and-resolvers) that gives two different answers
to the same question fails the turn, with a message that names it.

### What each run line tells you

A run line sits under the last thing the run produced. It shows how the run ended, its
steps, its time, its tokens and its full cost. Full cost counts the run's model calls,
the [host](./glossary.md#host)'s records of outside calls, and every run inside it, such as a [compaction](./glossary.md#compaction). A
cost that leaves something out reads "at least". Failed tool calls and retried model
requests show on the line.

Money shows only when you give `whorl-dev` a [price sheet](./glossary.md#price-sheet). Without one, cost reads
`unpriced` and the tokens still show. [`run-report.md`](./run-report.md) explains how the
cost and time add up.

A reply a [guardrail](./glossary.md#guardrail) checked wears a badge: `checked`, `replaced`, `edited` or
`check failed`. When several checks ran, the badge shows the verdict that changed the
reply most and how many checks ran. A reply the model wrote again after a check asked
for a retry also wears `asked again`, which opens the step whose text was held back. The
run's line counts those retries.

### Live updates

The screen follows the conversation as events arrive, and keeps your place while a run
writes underneath you. Streamed reply text shows only for runs this server runs itself,
because streamed text never enters the log. For a run hosted in another process, the
screen shows its recorded events a second or two late.

When something is stuck, a warning strip appears at the top: a waiting tool past its
deadline, a run whose last record leaves a model call open, or a reader that has not
caught up. A reader you expect but that never started shows as "not started" once you
name it in `readers`.

## What the terminal prints

`whorl-dev` prints a line as each thing happens, so you can see that your agent is working
without leaving your editor. It is on with nothing to set up:

```text
whorl-dev listening on http://127.0.0.1:4319
  agent   weather
  model   claude-sonnet-5
  db      /home/me/weather/data/whorl.db
  config  /home/me/weather/whorl.config.ts

09:14:02  amber-heron-4821  turn started (weather)
09:14:04  amber-heron-4821    model claude-sonnet-5  1.9s  [1,204 in (1,100 cached), 88 out, 0.0019 USD]
09:14:04  amber-heron-4821    tool get_forecast  212ms
09:14:06  amber-heron-4821    model claude-sonnet-5  1.6s  [1,310 in (1,204 cached), 102 out, 0.0022 USD]
09:14:06  amber-heron-4821  turn completed in 3.8s [2 model calls, 1 tool call, 2,514 in, 190 out, 0.0041 USD]
```

- **The start names every agent** and its model, one to a line when there are several.
- **Each line starts with the time and the conversation.** The figures are the ones the
  screen shows. Money appears when the config has a
  [price sheet](./configuring-an-agent.md#showing-what-it-costs).
- **A failure is red and says why**, with the error code and message. A failed turn ends
  with its run id, which `whorl runs trace` takes.
- **A wait or a change is yellow.** A model request being tried again, a tool call that was
  denied and a [guardrail](./glossary.md#guardrail) that changed a reply each get a line, so
  a slow turn explains itself.
- **A paused turn names the tool it waits for.**
- **What was said stays out.** Messages, replies and tool arguments never print. An error
  message does, and it can quote content, so read the lines before you paste them somewhere
  public.

`--quiet` keeps only the failures and the yellow lines. Only runs that `whorl-dev` itself
runs appear, replays and [compactions](./glossary.md#compaction) included. A run another
process writes shows on the screen and not in the terminal.

### When a version was not bumped

Hooks, resolvers and guardrails carry a [version](./configuring-an-agent.md#versions) you bump when
their code changes. When you forget, runs from before and after the change carry the same
label. So at start `whorl-dev` compares each one with what it last saw under that version,
along with a system prompt you labeled yourself, and prints a yellow line for each that
changed:

```text
guardrail "tone" changed but its version is still "1". Bump the version if it behaves differently, so new runs can be told from old ones.
```

- **Each change is reported once.** Keep the version if the change made no difference.
- **It compares the function's own text.** It misses an edit to a helper the function
  calls, and it reports a function you only reformatted.
- **The hashes sit beside the database**, in `<database>.versions.json`. Deleting that file
  is safe. The next start has nothing to compare with, and writes it again.

A server you make with `createDevtoolsServer` prints nothing about runs. Pass it a `log`
function to get each line.

## The CLI

The `whorl` CLI opens the database itself and calls the same functions as the server. It
works without a server running.

| Command                                    | What it prints                                   |
| ------------------------------------------ | ------------------------------------------------ |
| `whorl tenants`                            | Tenants, with names and last activity            |
| `whorl conversations list`, `show`         | Conversations, or one conversation's tree        |
| `whorl conversations cost`, `report`       | A conversation's spend and time                  |
| `whorl conversations archive`, `unarchive` | Hide a conversation from the list, or show it    |
| `whorl runs list`, `trace`                 | A conversation's runs, or one run step by step   |
| `whorl runs cost`, `report`, `score`       | One run's spend, time and scores                 |
| `whorl runs request`, `verify`, `slots`    | What the model was sent, and whether it rebuilds |
| `whorl runs suspended`                     | What a waiting run is waiting for                |
| `whorl health`                             | Stuck runs, expired waits and lagging readers    |
| `whorl replay`, `whorl compare`            | Replay a run, and compare two runs               |

Three rules make it easy for a program to drive:

- **It prints JSON only.** The objects match what the server returns, field for field.
- **Each output carries the ids the next command takes.** A list of failed runs gives
  run ids a [replay](./glossary.md#replay) accepts. A replay gives a run id a compare accepts.
- **The exit code is the answer.** 0 means it ran and the answer is clean. 1 means it ran
  and the answer is not, such as a replay that diverged. 2 means it could not run.

`whorl conversations list` takes `--search <text>`, `--agent <name>`, `--since <date>` and `--limit <n>`,
the same filters as the sidebar, and `--archived include` or `--archived only` to list
archived conversations, or `--deleted include` for ones marked deleted.
`whorl conversations archive <id>`, `unarchive <id>` and `delete <id>` write as
`--principal`, which defaults to `devtools`. `delete` and `destroy` wait for the config's
`readers`, or every reader the database has seen when it names none. They exit 1 while a reader holds a deletion up, and `whorl health` lists every
conversation still waiting. `--since` takes an ISO date or epoch milliseconds, and
`--limit` defaults to 100. The output carries `matched`, the count before the limit, so a
script can tell when it saw only part of the list.

`--config` reads the same file `whorl-dev --config` reads, for the database, the price
sheet and host records. A host whose log lives in Postgres writes a short bin that calls
`runCli` with an `openDriver` function that opens its own driver.

## Host records beside a run

A tool may call services Whorl never sees, such as a paid forecast API. If the host
records those calls, the dev tools show them under the tool call they belong to and count
them in the run's cost. Pass a `hostRecords` provider to `createDevtoolsServer`, `runCli`
or the `whorl-dev` config. A host with no records table of its own can pass
`hostRecorder` instead. [`host-records.md`](./host-records.md) covers both.

A host record is never an event. It keeps its own id and attaches to its run and tool
call. A record still running at the last update shows its end on the next event.

## Naming tenants

The dev tools only know [tenant](./glossary.md#tenant) ids. Pass `labelTenant` to `createDevtoolsServer` to show
a name beside each id. A request that names no tenant gets the database's only tenant. With
none or several, the server answers 400 with `code` set to `no-tenants` or
`ambiguous-tenant`, and the request must pass `?tenant=`. On an empty database the
sidebar offers a tenant id field, and your first message creates that tenant.

## Safety rules

- **The server listens on localhost only by default.** It shows content without hiding
  anything, and has no login of its own.
- **Only look at a live application's conversations.** Opening a writer on a conversation
  makes the old writer's next write fail. The server opens one the first time you send,
  resume, archive or delete there, and nothing stops you doing that to a conversation another
  program is running. Opening a conversation to read it takes no writer. A replay writes to a
  copy.
- **Writes need a host.** Sending, resuming, replaying, archiving and deleting through
  the server need the `host` option and answer 501 without it.
- **The CLI takes a conversation's writer only for the moment it archives or deletes.** That makes a
  running `whorl-dev`'s writer on the same conversation stale. `whorl-dev` notices on its
  next write and opens a fresh writer, so the message still lands. A run that is writing
  at that moment fails, so archive from the CLI when no run is going.
- **Secrets never show.** A secret is dropped before the event is written, so no reader
  can show it.

## Decisions behind this page

- [0015](./decisions/0015-one-function-library-two-front-ends.md): one function library,
  with the server and the CLI as thin front ends.
- [0016](./decisions/0016-a-second-server-for-the-dev-tools.md): the dev tools run their
  own server, apart from the runtime routes.
- [0017](./decisions/0017-the-dev-tools-server-is-a-host.md): the dev tools server is an
  ordinary host, and the web UI is the development client.
- [0050](./decisions/0050-archive-is-an-event-and-changes-only-listing.md): archive is an
  event, and it changes only listing.
- [0077](./decisions/0077-whorl-dev-runs-several-agents.md): one `whorl-dev` runs several
  agents over one database.

## Open issues

- Missing dev tools views, promote to case, and annotate ([#64](https://github.com/rrharvey/whorl/issues/64))
- Review [skill](./glossary.md#skill) for the CLI ([#65](https://github.com/rrharvey/whorl/issues/65))
