# Start here

Whorl is an agent framework built on one idea: every fact about a conversation lives in a
single, ordered, durable event log, and everything else is a view computed from that log.
Conversation history, the audit trail, metrics, diagnostics, and the live client stream
are all such views. Each view is stored for quick access and rebuildable from the log at
any time, the way a checked-out working tree in git is a convenient copy you can delete
and rebuild from the commit history. The log wins every disagreement, the way git history
does. The payoff: the history the model saw, the history the user saw, and
the record of what happened can never quietly disagree. You can even rebuild the exact
bytes a past model call sent and check them against a recorded hash.

The fastest way to try it is `@rrharvey/whorl-agent` plus `whorl-dev`. One `createAgent()`
call turns a system prompt, a model, and your tools into a running agent with a web UI, a
SQLite file, and the full paper trail. The five-minute path below walks through it.

Status, honestly: 1.0. The packages are published privately to GitHub Packages,
and never to the public npm registry. All seven build stages are done and tested. "Built" means the pieces exist and do what the design says. It does not mean
finished, and the section at the bottom says what is not built.

Read this page, then [`how-a-turn-runs.md`](./how-a-turn-runs.md), then
[`event-log.md`](./event-log.md). [`README.md`](./README.md) indexes every page, grouped by task.

## The one big idea

Most agent frameworks bolt on history, tracing, metrics, and audit as separate features,
and each feature writes its own record at its own point in the loop. Those records drift.
The trace says one thing, the UI says another, and nobody can tell you which bytes the
model actually received.

Whorl inverted that. The agent loop writes durable events to one append-only log, and
every other feature reads the log. The docs call these readers **projections**. When you
see that word, think "a view computed from the log." [`event-log.md`](./event-log.md)
explains the whole model. [`how-a-turn-runs.md`](./how-a-turn-runs.md) shows one turn
writing to it, step by step.

## The map

The repo is a pnpm workspace with 24 packages. They layer cleanly, and the layers are the
reading order for the code:

| Layer               | Package                                                    | What it holds                                                                                                 |
| ------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Foundations         | [`whorl-events`](../packages/events)                       | What every event carries: the shared fields, identifiers, content parts. Its README is the consumer contract. |
|                     | [`whorl-slots`](../packages/slots)                         | Slot declarations: named state shown to the model outside the transcript                                      |
|                     | [`whorl-tools`](../packages/tools)                         | The tool declaration, and how a replay matches recorded calls                                                 |
| The log             | [`whorl-log`](../packages/log)                             | The storage driver interface, the writer that owns ordering, projection machinery                             |
|                     | [`whorl-sqlite`](../packages/sqlite)                       | The reference driver, on `node:sqlite`                                                                        |
|                     | [`whorl-postgres`](../packages/postgres)                   | A driver on Postgres, for many processes sharing one log. Depends on `pg`.                                    |
|                     | [`whorl-memory`](../packages/memory)                       | A second driver, in memory, proving the contract is portable                                                  |
|                     | [`whorl-conformance`](../packages/conformance)             | The test kit that qualifies a driver                                                                          |
|                     | [`whorl-store-conformance`](../packages/store-conformance) | The test kit that qualifies a family of durable stores                                                        |
| The core            | [`whorl-conversation`](../packages/conversation)           | The message tree, and the commands that change it                                                             |
|                     | [`whorl-run`](../packages/run)                             | The turn: building each model call's context, running tools, pausing and resuming, crash recovery             |
| Views over the log  | [`whorl-client`](../packages/client)                       | What the least trusted consumer may see, and nothing else                                                     |
|                     | [`whorl-audit`](../packages/audit)                         | What was done and on whose authority                                                                          |
|                     | [`whorl-metrics`](../packages/metrics)                     | Tokens, latency, and cost, derived from the log                                                               |
|                     | [`whorl-diagnostics`](../packages/diagnostics)             | Sampled traces, live deltas, and faults that never become events                                              |
|                     | [`whorl-eval`](../packages/eval)                           | Scoring, replay, datasets, and experiments over recorded runs                                                 |
|                     | [`whorl-sqlite-stores`](../packages/sqlite-stores)         | Durable rows for every projection, in the log's own file                                                      |
|                     | [`whorl-postgres-stores`](../packages/postgres-stores)     | The same durable rows, in the Postgres database the log lives in. Depends on `pg`.                            |
| Hosts and providers | [`whorl-http`](../packages/http)                           | An HTTP host: streams events out, accepts commands in                                                         |
|                     | [`whorl-browser`](../packages/browser)                     | The client for that host, and the tree it rebuilds                                                            |
|                     | [`whorl-anthropic`](../packages/anthropic)                 | The Anthropic renderer and adapter. Depends on `@anthropic-ai/sdk`.                                           |
|                     | [`whorl-agent`](../packages/agent)                         | `defineAgent`, `createAgent` and `tool`: one agent definition, run anywhere                                   |
| Dev tools           | [`whorl-devtools`](../packages/devtools)                   | A function library, an HTTP server, and the `whorl` / `whorl-dev` CLIs                                        |
|                     | [`whorl-devtools-ui`](../packages/devtools-ui)             | The web UI `whorl-dev` serves                                                                                 |

## The five-minute path

You need [Node.js](https://nodejs.org) 24+, [pnpm](https://pnpm.io) 11+, an Anthropic
API key, and a GitHub token that can read rrharvey's packages. The packages are private
on GitHub Packages. The README's
[installing section](../README.md#installing-from-github-packages) shows the `.npmrc`
lines your project and your user-level `~/.npmrc` need, and which token to use.

**1. Install the packages** in your project:

```sh
pnpm add @rrharvey/whorl-agent @rrharvey/whorl-anthropic
pnpm add -D @rrharvey/whorl-devtools @rrharvey/whorl-devtools-ui
```

`whorl-devtools-ui` holds the built web UI, and `whorl-dev` finds it among your
project's dependencies. To work from a clone of whorl instead, build the repo and the UI
there:

```sh
pnpm install
pnpm build
pnpm --filter @rrharvey/whorl-devtools-ui build
```

**2. Describe your agent.** `whorl-dev` reads a `devtools.local.mjs` from the directory
you run it in. That name is only the default. `whorl-dev --config <path>` loads any other
file, and on Node 24 that file can be a `.ts` file with no build step. Paths inside the
config resolve from the config file's own folder.
[`configuring-an-agent.md`](./configuring-an-agent.md#running-it-under-whorl-dev) lists
every flag. `createAgent` builds the shape that file exports:

```js
// devtools.local.mjs
import { createAgent, tool } from '@rrharvey/whorl-agent'
import { anthropicAdapter, anthropicRenderer, DEFAULT_MODEL } from '@rrharvey/whorl-anthropic'

const time = tool({
  name: 'current_time',
  description: 'The current time as an ISO 8601 string.',
  inputSchema: { type: 'object', properties: {} },
  run: () => new Date().toISOString(),
})

export default createAgent({
  renderer: anthropicRenderer,
  adapter: anthropicAdapter({ apiKey: process.env.ANTHROPIC_API_KEY }),
  model: DEFAULT_MODEL,
  systemPrompt: 'You are a concise assistant.',
  tools: [time],
})
```

`tool()` takes a name, a description, a JSON schema, and a function. Leave `effectful`
off for a tool that only reads something. Set it, and answer `honorsIdempotencyKey`
beside it, for a tool that changes the world. (`honorsIdempotencyKey` asks one question:
after a crash, is it safe to run this tool again with the same arguments?)

**3. Serve it:**

```sh
pnpm exec whorl-dev  # in your project; from a clone, run
                       # node <clone>/packages/devtools/dist/serve.js instead
```

It prints `whorl-dev listening on http://127.0.0.1:4319 (...)`. Open that URL. The web
UI is your client: chat with the agent there, and watch the event stream it records while
you do.

**4. Look at what you got.** A `data/agent.db` file now holds every event. Beside it sits
`data/agent.db.secret-key`, generated on first run with a warning. Keep that file: it is
the key that lets hashes of dropped secrets be checked later, and it lives beside the
database because it must not live inside the thing it protects.

Two things worth knowing about the defaults `createAgent` chose for you:

- `systemPromptVersion` defaults to `'agent@1'`. Bump it whenever the prompt text
  changes, because the version is recorded on every turn and is how you tell old runs
  from new ones later.
- `whorl-dev` owns the one writer this conversation gets. A second process that ran
  its own turn loop against the same database would take over that writer slot, and the
  first process's next write would be rejected. Talk to the agent through the UI.
  [`devtools.md`](./devtools.md) explains the rule.

`createAgent` is two steps in one call. `defineAgent` describes the agent, and
`agentServeConfig` places it in `whorl-dev`. When your project grows its own server or
eval suite, export the definition and hand it to `agentRunOptions` there, so every place
runs the same agent. The definition also holds slots, resolvers, hooks and a guardrail.
[`configuring-an-agent.md`](./configuring-an-agent.md) shows each field and how each
host places the definition.

## A worked example to read

[`examples/chat`](../examples/chat) is a terminal chat that uses the stack directly, with
no facade: it wires the driver, the writers, the projections, and one tool by hand, in
about 900 commented lines. Its README walks the recorded run stream line by line. Run it
with `pnpm chat`, then type `/log`, `/verify`, `/cost`, and `/audit` to read back what
your own turn just wrote. [`how-a-turn-runs.md`](./how-a-turn-runs.md) is the same
walkthrough in document form.

## Where the project stands

All seven build stages are done: the log, the conversation tree, the first end-to-end
turn, tools, slots, the projections, and eval. Every piece is tested and does what the design
documents say.

That claim has honest edges, recorded here so nobody discovers them the hard way:

- Some late machinery is wired up only by tests. Dataset capture, the sweep that carries
  a deletion into dataset copies, and the experiment runner are functions a host calls,
  and no host calls them on a schedule.
- Not built: the `matcher` and `positional` match tiers ([#64](https://github.com/rrharvey/whorl/issues/64),
  [#65](https://github.com/rrharvey/whorl/issues/65)), the `simulate` and `live` miss
  policies ([#66](https://github.com/rrharvey/whorl/issues/66),
  [#67](https://github.com/rrharvey/whorl/issues/67)), LLM judges
  ([#68](https://github.com/rrharvey/whorl/issues/68)), and content checks on run output
  ([#69](https://github.com/rrharvey/whorl/issues/69)).
- Known bug: experiment totals miss sub-run spend
  ([#55](https://github.com/rrharvey/whorl/issues/55)).
- Every schema version was reset to 1 on 2026-08-16, before anything shipped. If you have
  a development database from before then, delete it and let it rebuild.

Open questions, unbuilt features, and known bugs live in
[GitHub issues](https://github.com/rrharvey/whorl/issues), never in these docs. A doc's
"Open issues" section links the ones that touch it.

The full build history, stage by stage, used to live in `docs/implementation-plan.md`.
We deleted it once the build caught up with it. Git history keeps the final text
(`git show 57b6005:docs/implementation-plan.md`).

## Where next

- [`how-a-turn-runs.md`](./how-a-turn-runs.md) shows one message becoming one answer,
  with every event it writes along the way.
- [`event-log.md`](./event-log.md) explains the log, the projections, redaction,
  deletion, and why the whole design hangs together.
- [`README.md`](./README.md) lists every page, grouped by what you are doing.
