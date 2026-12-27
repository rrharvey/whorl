# Start here: what Whorl is

<!-- covers: packages/whorl/src/agent/** packages/devtools/src/serve.ts examples/chat/** -->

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

You need [Node.js](https://nodejs.org) 24 or later, [pnpm](https://pnpm.io) 12 or later,
and an Anthropic API key. The packages are on the public npm registry.

**1. Install the packages.**

```sh
pnpm add @rharvey/whorl @rharvey/whorl-anthropic
pnpm add -D @rharvey/whorl-devtools
```

**2. Describe your agent.** `whorl-dev` reads `whorl.config.ts` from the folder you run
it in. Node 24 runs the TypeScript as it is, with no build step.

```ts
// whorl.config.ts
import { createAgent, tool } from '@rharvey/whorl'
import { anthropicProvider, DEFAULT_MODEL } from '@rharvey/whorl-anthropic'

const time = tool({
  name: 'current_time',
  description: 'The current time as an ISO 8601 string.',
  inputSchema: { type: 'object', properties: {} },
  run: () => new Date().toISOString(),
})

export default createAgent({
  provider: anthropicProvider(), // reads ANTHROPIC_API_KEY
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
records as you go. The terminal prints a line for each step too, and says why when one
fails.

**4. Look at what you got.** `data/agent.db` now holds every event. Beside it,
`data/agent.db.secret-key` holds a development key Whorl generated on the first run.
**Keep the key file with the database and never delete it on its own**, because the hashes
of dropped secrets can only be checked with it. A server for real users keeps its key in a
secret store ([`secret-key.md`](./secret-key.md)).

Two defaults are worth knowing:

- `systemPromptVersion` defaults to the start of a hash of the prompt text, so it changes
  whenever the text does. Whorl records it on every [turn](./glossary.md#turn), and it is how you tell runs
  with the old prompt from runs with the new one.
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
import type { AgentDefinition, ModelProvider } from '@rharvey/whorl'
declare const agent: AgentDefinition
declare const provider: ModelProvider
-->

```ts
import { startConversation } from '@rharvey/whorl'

const chat = await startConversation(agent, provider)
console.log((await chat.send('Is it raining in Lisbon?')).text)
await chat.close()
```

[`examples/chat`](../examples/chat) is a terminal chat that wires the same pieces by hand,
with no `createAgent`. Run it with `pnpm chat` from a clone of the Whorl repository. It has commands of its own you
type at its prompt: `/log` prints the events a turn wrote, `/verify` checks that the log can
rebuild the request, `/cost` shows what was spent, and `/audit` shows the audit trail. They
belong to that example, so your own agent does not have them.

## The packages

Whorl ships as one core package and a few small ones. `@rharvey/whorl` holds every part
with no outside dependency, each behind its own entry, and the parts form layers: each
depends only on the ones above it. The others are split off for the outside library each
needs. The [API reference](./reference/api/README.md) has a page per entry.

| Layer       | Entries or packages                                                                                                                                            | What they do                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Foundations | `@rharvey/whorl/events`, `@rharvey/whorl/slots`, `@rharvey/whorl/tools`                                                                                        | The event shape, slot declarations, tool declarations                                                   |
| The log     | `@rharvey/whorl/log`, `@rharvey/whorl/sqlite`, `@rharvey/whorl/memory`, `@rharvey/whorl-postgres`                                                              | Storage drivers and the writer that keeps events in order                                               |
| The core    | `@rharvey/whorl/conversation`, `@rharvey/whorl/run`                                                                                                            | The message tree, and the turn loop                                                                     |
| Views       | `@rharvey/whorl/client`, `@rharvey/whorl/audit`, `@rharvey/whorl/metrics`, `@rharvey/whorl/diagnostics`, `@rharvey/whorl/eval`, `@rharvey/whorl-opentelemetry` | Projections over the log                                                                                |
| Hosts       | `@rharvey/whorl/http`, `@rharvey/whorl/browser`, `@rharvey/whorl-react`, `@rharvey/whorl`, `@rharvey/whorl-anthropic`, `@rharvey/whorl-openai`                 | A web server, its browser client, the React hooks, `defineAgent` and `createAgent`, the model providers |
| Tools       | `@rharvey/whorl-devtools`, `@rharvey/whorl-testing`                                                                                                            | `whorl-dev` with its web UI, and the conformance kits                                                   |

## Open issues

- Model judges for evals: [#60](https://github.com/rrharvey/whorl/issues/60)
- Content checks on run output: [#61](https://github.com/rrharvey/whorl/issues/61)

Next on the reading path: [How a turn runs](./how-a-turn-runs.md).
