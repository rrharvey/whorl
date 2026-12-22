<!-- Generated from the repository README by pnpm docs:generate. Edit README.md instead. -->

<p align="center">
  <img src="https://raw.githubusercontent.com/rrharvey/whorl/main/packages/devtools/ui/public/whorl.svg" alt="The Whorl logo, a spiral like a breaking wave" width="120">
</p>

<h1 align="center">Whorl</h1>

<p align="center">
  Build AI agents in TypeScript, and see exactly what they did.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@rharvey/whorl"><img src="https://img.shields.io/npm/v/@rharvey/whorl" alt="npm version"></a>
  <a href="https://github.com/rrharvey/whorl/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

Whorl runs the agent loop for you. You give it a system prompt, a model and a few tools,
and it sends the conversation to the model, runs the tools the model asks for, and
repeats until the model answers. You get a working agent from one call, with a local web
UI to chat with it and watch every step.

Under the hood, Whorl writes every fact about a conversation to one log: each message,
model call, tool call and result. The chat history, the costs, the audit trail and the
dev tools are all read from that log, so they always agree with each other. When an
answer looks wrong, you can see the exact text the model was sent.

## Why you might like it

- **Small to start.** One `createAgent()` call and the `whorl-dev` command give you a
  running agent, a chat UI and a SQLite file. No server to write first.
- **Nothing hidden.** The dev tools show each request as the model received it, with its
  tokens, cost and timing.
- **Your choice of model.** Providers for Anthropic, OpenAI, and any host that copies
  OpenAI's API, such as Ollama or Groq, ship today. A provider is a small interface you
  can write for any other.
- **Grows with you.** Move from SQLite to Postgres, serve agents over HTTP to a browser,
  and test with a scripted model that needs no API key.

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

Open the address it prints, `http://127.0.0.1:4319` by default, and say hello. Each
message, model call and tool call appears beside the chat as it happens.

To use OpenAI, swap in `@rharvey/whorl-openai` ([`docs/openai.md`](https://github.com/rrharvey/whorl/blob/main/docs/openai.md)). The
same package runs local models on Ollama or LM Studio, and hosted ones on Groq or
OpenRouter ([`docs/openai-compatible-hosts.md`](https://github.com/rrharvey/whorl/blob/main/docs/openai-compatible-hosts.md)).

## Learn more

- [Start here](https://github.com/rrharvey/whorl/blob/main/docs/start-here.md) explains what Whorl is and walks through the
  example above in more detail. It opens a five-page reading path on how Whorl works.
- [The user guide](https://github.com/rrharvey/whorl/blob/main/docs/user-guide.md) covers building a real agent: tools, prompt
  slots, hooks, guardrails and skills.
- [The docs index](https://github.com/rrharvey/whorl/blob/main/docs/README.md) lists every page by task, and the
  [API reference](https://github.com/rrharvey/whorl/blob/main/docs/reference/api/README.md) has a page per package.

## Examples

- [`examples/chat`](https://github.com/rrharvey/whorl/tree/main/examples/chat) is a chat in your terminal. Run `pnpm chat` from a
  clone of this repository, then type `/log` or `/cost` to read back what a turn recorded.
- [`examples/recorded-tool`](https://github.com/rrharvey/whorl/tree/main/examples/recorded-tool) runs a weather tool in
  `whorl-dev` with a scripted model, so it needs no API key.
- [`examples/web-host`](https://github.com/rrharvey/whorl/tree/main/examples/web-host) serves an agent to a browser page, and lists
  what a real deployment must change.

## Packages

All the packages are released together under one version, so any set you install was
built and tested together.

| Package                                                                                      | What it gives you                                                   |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`@rharvey/whorl`](https://www.npmjs.com/package/@rharvey/whorl)                             | The agent loop, storage on SQLite or in memory, HTTP hosting, evals |
| [`@rharvey/whorl-anthropic`](https://www.npmjs.com/package/@rharvey/whorl-anthropic)         | Claude models through the Anthropic SDK                             |
| [`@rharvey/whorl-openai`](https://www.npmjs.com/package/@rharvey/whorl-openai)               | OpenAI models, and any host that copies OpenAI's API                |
| [`@rharvey/whorl-react`](https://www.npmjs.com/package/@rharvey/whorl-react)                 | A React hook for a chat page                                        |
| [`@rharvey/whorl-postgres`](https://www.npmjs.com/package/@rharvey/whorl-postgres)           | Storage on Postgres                                                 |
| [`@rharvey/whorl-opentelemetry`](https://www.npmjs.com/package/@rharvey/whorl-opentelemetry) | Each run, model call and tool call sent to OpenTelemetry            |
| [`@rharvey/whorl-devtools`](https://www.npmjs.com/package/@rharvey/whorl-devtools)           | The `whorl-dev` command and its web UI                              |
| [`@rharvey/whorl-testing`](https://www.npmjs.com/package/@rharvey/whorl-testing)             | Test kits for writing your own storage driver                       |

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
