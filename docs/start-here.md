# Start here: what Whorl is

<!-- covers: packages/agent/src/** packages/devtools/src/serve.ts examples/chat/** -->

Whorl is a framework for building AI agents. An agent is a program that sends a
conversation to a language model, runs the tools the model asks for, and repeats until
the model gives an answer. Whorl runs that loop for you, and it writes down every fact
about it in one place.

That place is the [log](./glossary.md#log): an ordered list of [events](./glossary.md#event) for each [conversation](./glossary.md#conversation), stored in a
database and never edited. A user's message is an event. So is each model call, each tool
call, and each result. Everything else Whorl shows you is computed from the log: the chat
history, the audit trail, the cost figures and the dev tools. Because they all read the
same log, they cannot quietly disagree. You can even rebuild the exact request a past
model call sent and check it against a hash Whorl recorded at the time.

This page is the first of five that explain how Whorl works. Read them in order. Each one
is short and has one diagram. After them, the [docs index](./README.md) lists every
page by task.

The fastest way to try Whorl is `createAgent()` plus the `whorl-dev` command. One call
turns a system prompt, a model and your tools into a running agent with a web UI and a
local SQLite file. The last sections of this page walk through it and map the packages.

## The reading path

1. **What Whorl is.** This page.
2. [How a turn runs](./how-a-turn-runs.md): one user message becoming one answer, and the
   events written along the way.
3. [How the prompt is built](./context-assembly.md): how Whorl decides what the model sees
   on each call.
4. [What is stored, and how it survives a crash](./surviving-a-crash.md): the log, the
   views built from it, and what happens when a process dies mid-turn.
5. [Seeing what happened](./seeing-what-happened.md): the dev tools, the [run report](./glossary.md#run-report), the
   cost figures and the [traces](./glossary.md#trace).

## The one idea

Many agent frameworks add history, tracing, cost tracking and audit as separate
features. Each feature writes its own record at its own point in the loop, and the
records drift apart. The trace says one thing, the screen says another, and nobody can
say which bytes the model received.

Whorl writes one record. The agent loop appends events to the log, and every other
feature reads the log.

```mermaid
flowchart LR
  user([User message]) --> loop[Turn loop]
  loop -->|appends events| log[(Event log)]
  loop <-->|requests and replies| model([Model])
  loop <-->|calls and results| tools([Your tools])
  log --> history[Chat history]
  log --> client[Client stream]
  log --> audit[Audit trail]
  log --> metrics[Tokens and cost]
  log --> devtools[Dev tools]
```

The docs call each reader a **projection**. A [projection](./glossary.md#projection) is a view built from the log,
the way a git working tree is a copy built from the commit history. You can delete a
projection and rebuild it from the log, and the log wins every disagreement.
[`event-log.md`](./event-log.md) explains the log in depth.

## Try it in five minutes

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) 11 or later,
an Anthropic API key, and a GitHub token that can read rrharvey's packages. The packages
are published privately to GitHub Packages, never to the public npm registry. The
README's [installing section](../README.md#installing-from-github-packages) shows the
`.npmrc` lines you need.

**1. Install the packages.**

```sh
pnpm add @rrharvey/whorl-agent @rrharvey/whorl-anthropic
pnpm add -D @rrharvey/whorl-devtools @rrharvey/whorl-devtools-ui
```

**2. Describe your agent.** `whorl-dev` reads `devtools.local.mjs` from the folder you
run it in. `whorl-dev --config <path>` loads another file, which can be a `.ts` file on
Node 24.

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

`tool()` takes a name, a description, a JSON schema and a function. For a tool that
changes something in the world, set `effectful` and answer `honorsIdempotencyKey`. That
second field asks whether the tool is safe to run again with the same arguments after a
crash.

**3. Serve it.** Run `pnpm exec whorl-dev` and open the address it prints, which is
`http://127.0.0.1:4319` by default. Chat with the agent there, and watch the events it
records as you go.

**4. Look at what you got.** `data/agent.db` now holds every event. Beside it,
`data/agent.db.secret-key` holds a key Whorl generated on the first run.

> **Keep the key file, and never delete it without the database.** Whorl uses it to
> make hashes that let you check later what a dropped secret was. If the key is lost,
> nobody can check those hashes again, and nothing in the database can bring it back. It
> lives outside the database because it must not sit inside the thing it protects.
> [`secret-key.md`](./secret-key.md) says how to keep it safe.

Two defaults are worth knowing:

- `systemPromptVersion` defaults to `'agent@1'`. Change it whenever you change the
  prompt text. Whorl records the version on every [turn](./glossary.md#turn), and it is how you tell old runs
  from new ones.
- `whorl-dev` is the only process that writes to this database. If a second process ran
  turns against the same file, it would take over, and `whorl-dev`'s next write would be
  rejected. Talk to the agent through the UI. [`devtools.md`](./devtools.md) explains why.

`createAgent` does two things. `defineAgent` describes the agent, and
`agentServeConfig` places it in `whorl-dev`. When your project grows its own server or
eval suite, export the definition and pass it to `agentRunOptions` there, so every place
runs the same agent. [`configuring-an-agent.md`](./configuring-an-agent.md) covers every
field.

To talk to the agent from a script or a test, with no server, use `startConversation`.
It keeps the log in memory and needs no key file:

<!-- docs-check setup
import type { AgentDefinition, AgentProvider } from '@rrharvey/whorl-agent'
declare const agent: AgentDefinition
declare const provider: AgentProvider
-->

```ts
import { startConversation } from '@rrharvey/whorl-agent'

const chat = await startConversation(agent, provider)
console.log((await chat.send('Is it raining in Lisbon?')).text)
await chat.close()
```

[`examples/chat`](../examples/chat) is a terminal chat that wires the same pieces by hand,
with no `createAgent`. Run it with `pnpm chat`, then type `/log`, `/verify`, `/cost` and
`/audit` to read back what your turn wrote.

## The packages

The repo is a pnpm workspace of 25 packages. They form layers, and each layer depends
only on the ones above it. The [API reference](./reference/api/README.md) has a page per
package.

| Layer       | Packages                                                                                          | What they do                                                      |
| ----------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Foundations | `whorl-events`, `whorl-slots`, `whorl-tools`                                                      | The event shape, slot declarations, tool declarations             |
| The log     | `whorl-log`, `whorl-sqlite`, `whorl-postgres`, `whorl-memory`, and two test kits                  | Storage drivers and the writer that keeps events in order         |
| The core    | `whorl-conversation`, `whorl-run`                                                                 | The message tree, and the turn loop                               |
| Views       | `whorl-client`, `whorl-audit`, `whorl-metrics`, `whorl-diagnostics`, `whorl-eval`, two store kits | Projections over the log                                          |
| Hosts       | `whorl-http`, `whorl-browser`, `whorl-anthropic`, `whorl-openai`, `whorl-agent`                   | A web server, its browser client, two model providers, the facade |
| Dev tools   | `whorl-devtools`, `whorl-devtools-ui`                                                             | The `whorl-dev` server and its web UI                             |

## Open issues

- Match tiers for replay: [#64](https://github.com/rrharvey/whorl/issues/64),
  [#65](https://github.com/rrharvey/whorl/issues/65)
- Miss policies for replay: [#66](https://github.com/rrharvey/whorl/issues/66),
  [#67](https://github.com/rrharvey/whorl/issues/67)
- Model judges for evals: [#68](https://github.com/rrharvey/whorl/issues/68)
- Content checks on run output: [#69](https://github.com/rrharvey/whorl/issues/69)
- Experiment totals miss [sub-run](./glossary.md#sub-run) spend: [#55](https://github.com/rrharvey/whorl/issues/55)

Next on the reading path: [How a turn runs](./how-a-turn-runs.md).
