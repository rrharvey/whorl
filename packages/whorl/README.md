<!-- Generated from the repository README by pnpm docs:generate. Edit README.md instead. -->

<p align="center">
  <img src="https://raw.githubusercontent.com/rrharvey/whorl/main/packages/devtools/ui/public/whorl.svg" alt="The Whorl logo, a spiral like a breaking wave" width="120">
</p>

<h1 align="center">Whorl</h1>

<p align="center">
  <strong>A TypeScript framework for building AI agents you can understand, while you build them and once they’re live.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rharvey/whorl"><img src="https://img.shields.io/npm/v/@rharvey/whorl?color=347433" alt="npm version"></a>
  <a href="https://github.com/rrharvey/whorl/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-347433" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://whorl.rharv.com/">Homepage</a> ·
  <a href="https://github.com/rrharvey/whorl/blob/main/docs/start-here.md">Start here</a> ·
  <a href="https://github.com/rrharvey/whorl/blob/main/docs/README.md">Docs</a> ·
  <a href="https://github.com/rrharvey/whorl/tree/main/examples">Examples</a> ·
  <a href="https://github.com/rrharvey/whorl/blob/main/CHANGELOG.md">Changelog</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/rrharvey/whorl/main/docs/images/app-beside-devtools-dark.png">
  <img src="https://raw.githubusercontent.com/rrharvey/whorl/main/docs/images/app-beside-devtools-light.png" alt="A shop's chat page beside the Whorl dev tools. The customer asks for a refund, and the dev tools show each model call and tool call behind the answer, with its cost and its time">
</picture>

## Watch your agent work

There are two ways to talk to your agent while you build it. Either way, the dev tools show every
model call and tool call behind each answer as it happens.

- **Chat in the dev tools.** They have a chat of their own, so you can start with only an agent and
  no app.
- **Use your own app.** Run the dev tools beside it, as in the picture above. Your app needs no
  extra code, because the dev tools read the database it already writes to.

In the picture, a customer asks a shop for a refund. The dev tools show what the agent did about it:

- **Why.** Open any model call to read the exact request it was sent. Here it includes the
  shop's refund rule and the order the agent looked up.
- **How long.** The answer took 3.2 seconds, and nearly all of it was the model.
- **How much.** It cost $0.0012, split by model call.

Here is the same kind of conversation held in the dev tools, with the chat in the middle:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/rrharvey/whorl/main/docs/images/devtools-dark.png">
  <img src="https://raw.githubusercontent.com/rrharvey/whorl/main/docs/images/devtools-light.png" alt="The Whorl dev tools on their own: a list of conversations, a chat with the agent, and each step of the run with its cost, its time and the full request the model was sent">
</picture>

[Try it in five minutes](#try-it-in-five-minutes) sets up the dev tools chat.
[Watch your app in the dev tools](https://github.com/rrharvey/whorl/blob/main/docs/devtools-beside-your-app.md) covers the other way, with a
sample you can run with one command and no API key.

## How it works

Whorl runs the agent loop for you. It sends the conversation to the model, runs the tools
the model asks for, and repeats until the model answers. It writes each of those steps to
one log in your own database. The chat, the costs and the dev tools all read that log, so
they always agree.

## Built for production

The log you debug with is also the record you keep. In production it can tell you:

- **Who approved an action.** A tool can wait for a person, and
  [their decision is recorded](https://github.com/rrharvey/whorl/blob/main/docs/approving-tool-calls.md).
- **What the model was sent.** Whorl [rebuilds a past request](https://github.com/rrharvey/whorl/blob/main/docs/context-record.md) and
  checks it against a hash of the original.
- **What happened in a crash.** A tool that changes something is
  [recorded before it runs](https://github.com/rrharvey/whorl/blob/main/docs/surviving-a-crash.md).

Add the [audit trail](https://github.com/rrharvey/whorl/blob/main/docs/event-log.md#the-audit-trail) to your server to keep every tool
call, decision and deletion in SQLite or Postgres, with the ID of who acted. It never holds
message text, so it can outlive [a deleted conversation](https://github.com/rrharvey/whorl/blob/main/docs/deleting-a-conversation.md).

## Try it in five minutes

You need [Node.js](https://nodejs.org) 24 or later and an Anthropic API key in
`ANTHROPIC_API_KEY`.

**1. Install the packages.**

```sh
pnpm add @rharvey/whorl @rharvey/whorl-anthropic
pnpm add -D @rharvey/whorl-devtools
```

**2. Describe your agent** in `whorl.config.ts`. Node runs the TypeScript as it is, with
no build step.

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

**3. Run it.**

```sh
pnpm exec whorl-dev
```

Open the address it prints, `http://127.0.0.1:4319` by default. Type any tenant name, such as
`me`, and press **Use**, then **Start**, and say hello. A tenant is one customer of your app.
Each message, model call and tool call appears beside the chat as it happens.

To use OpenAI, swap in `@rharvey/whorl-openai` ([`docs/openai.md`](https://github.com/rrharvey/whorl/blob/main/docs/openai.md)). The
same package runs local models on Ollama or LM Studio, and hosted ones on Groq or
OpenRouter ([`docs/openai.md`](https://github.com/rrharvey/whorl/blob/main/docs/openai.md)).

## What you get

- **[Dev tools](https://github.com/rrharvey/whorl/blob/main/docs/devtools.md).** Chat with your agent and open any model call to see its
  request, tokens, cost and timing.
- **[Approvals](https://github.com/rrharvey/whorl/blob/main/docs/approving-tool-calls.md).** Mark a tool as needing approval, and the
  run waits for a person.
- **[Crash recovery](https://github.com/rrharvey/whorl/blob/main/docs/surviving-a-crash.md).** A restarted server picks up the
  conversation from the log.
- **[Evals](https://github.com/rrharvey/whorl/blob/main/docs/evals.md).** Try a new prompt or model on recorded conversations, with
  the tool results they had the first time.
- **[A chat for your app](https://github.com/rrharvey/whorl/blob/main/docs/hosting.md).** Serve agents over HTTP, and use the browser
  client or the [React hooks](https://github.com/rrharvey/whorl/blob/main/docs/react.md).
- **[MCP tools](https://github.com/rrharvey/whorl/blob/main/docs/mcp-tools.md).** Give your agent the tools from an MCP server.
- **[SQLite or Postgres](https://github.com/rrharvey/whorl/blob/main/docs/storage.md).** Start with a file, and move to Postgres when
  you need more than one server.

## Learn more

- [Start here](https://github.com/rrharvey/whorl/blob/main/docs/start-here.md) is the first of five short pages that build one agent:
  run it, look inside, give it tools, tell it about your user, and crash it on purpose.
- [The docs index](https://github.com/rrharvey/whorl/blob/main/docs/README.md) lists every other page by what you want to do.

## Examples

- [`examples/chat`](https://github.com/rrharvey/whorl/tree/main/examples/chat) is a chat in your terminal. Run `pnpm chat` from a
  clone of this repository, then type `/log` or `/cost` to read back what a turn recorded.
- [`examples/recorded-tool`](https://github.com/rrharvey/whorl/tree/main/examples/recorded-tool) runs a weather tool in
  `whorl-dev` with a scripted model, so it needs no API key.
- [`examples/web-host`](https://github.com/rrharvey/whorl/tree/main/examples/web-host) serves an agent to a browser page, with the dev tools
  running beside it, and lists what a real deployment must change.

## Packages

All the packages are released together under one version, so any set you install was
built and tested together.

| Package                                                                                      | What it gives you                                                   |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`@rharvey/whorl`](https://www.npmjs.com/package/@rharvey/whorl)                             | The agent loop, storage on SQLite or in memory, HTTP hosting, evals |
| [`@rharvey/whorl-anthropic`](https://www.npmjs.com/package/@rharvey/whorl-anthropic)         | Claude models through the Anthropic SDK                             |
| [`@rharvey/whorl-openai`](https://www.npmjs.com/package/@rharvey/whorl-openai)               | OpenAI models, and any host that copies OpenAI's API                |
| [`@rharvey/whorl-react`](https://www.npmjs.com/package/@rharvey/whorl-react)                 | React hooks for a chat page                                         |
| [`@rharvey/whorl-postgres`](https://www.npmjs.com/package/@rharvey/whorl-postgres)           | Storage on Postgres                                                 |
| [`@rharvey/whorl-opentelemetry`](https://www.npmjs.com/package/@rharvey/whorl-opentelemetry) | Each run, model call and tool call sent to OpenTelemetry            |
| [`@rharvey/whorl-devtools`](https://www.npmjs.com/package/@rharvey/whorl-devtools)           | The `whorl-dev` command and its web UI                              |
| [`@rharvey/whorl-testing`](https://www.npmjs.com/package/@rharvey/whorl-testing)             | Test kits for writing your own storage driver or model provider     |

## Project status

Whorl is young and its version starts with 0, so a minor release may change the public
API. The release notes list those changes first. Imports from an entry ending in
`/advanced` are for building providers and storage drivers, and change more often than
the rest ([record 0057](https://github.com/rrharvey/whorl/blob/main/docs/decisions/0057-exports-carry-a-stability-tier.md)).

The [milestones](https://github.com/rrharvey/whorl/milestones) show what is planned next.

## Contributing

Questions, bug reports and pull requests are all welcome. Whorl has one maintainer, so
replies come as time allows. [`CONTRIBUTING.md`](https://github.com/rrharvey/whorl/blob/main/CONTRIBUTING.md) covers setting up the
repository, running the checks and getting a change in. Issues labelled
[good first issue](https://github.com/rrharvey/whorl/labels/good%20first%20issue) are a
good place to start.

Everyone taking part follows the [code of conduct](https://github.com/rrharvey/whorl/blob/main/CODE_OF_CONDUCT.md). To report a
security problem, see [`SECURITY.md`](https://github.com/rrharvey/whorl/blob/main/SECURITY.md). Whorl is released under the
[MIT License](https://github.com/rrharvey/whorl/blob/main/LICENSE).
