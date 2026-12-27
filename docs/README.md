# Whorl documentation

The pages are grouped by what you are doing. If you are new to Whorl, read the five
pages of the reading path below in order. Together they explain what Whorl is and how it
works, in about 5,200 words. Then [`user-guide.md`](./user-guide.md) walks you through
building an agent. Every page opens with a short summary that carries the key points.
[`glossary.md`](./glossary.md) defines the words Whorl uses.

## Learn how Whorl works

| Step | Document                                               | What it covers                                                     |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| 1    | [`start-here.md`](./start-here.md)                     | What Whorl is, the one idea behind it, a five-minute try, packages |
| 2    | [`how-a-turn-runs.md`](./how-a-turn-runs.md)           | One message in, one answer out, and what happens between           |
| 3    | [`context-assembly.md`](./context-assembly.md)         | What the model is sent on each call, and how to check it           |
| 4    | [`surviving-a-crash.md`](./surviving-a-crash.md)       | What is saved, what a crash can lose, and what happens next        |
| 5    | [`seeing-what-happened.md`](./seeing-what-happened.md) | The dev tools, the run report, cost, diagnostics and audit         |

## Build an agent

Write the agent, give it tools and state, and run it on your machine.

| Document                                                         | What it covers                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`user-guide.md`](./user-guide.md)                               | From an empty folder to a running agent, then tools, slots, a guardrail and skills |
| [`configuring-an-agent.md`](./configuring-an-agent.md)           | One agent definition, and how whorl-dev, a server, and an eval place it            |
| [`customizing-the-prompt.md`](./customizing-the-prompt.md)       | Hooks, resolvers and your own rules for what the model is sent                     |
| [`skills.md`](./skills.md)                                       | Instructions the model loads when a task needs them, and how long they stay        |
| [`checking-a-reply.md`](./checking-a-reply.md)                   | A guardrail that checks a step's text before the client sees it                    |
| [`step-settings.md`](./step-settings.md)                         | Picking the model, tools and system prompt for each step of a turn                 |
| [`structured-replies.md`](./structured-replies.md)               | A reply that must be JSON of a set shape, and what happens when it is not          |
| [`images-and-files.md`](./images-and-files.md)                   | Sending the model images, PDFs and text files with a message                       |
| [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) | A tool result that ends the run with the host's text, and no model step            |
| [`client-side-tools.md`](./client-side-tools.md)                 | Tools the browser runs, such as a confirm dialog, that pause the run               |
| [`approving-tool-calls.md`](./approving-tool-calls.md)           | A tool call that waits for a person's yes before it runs                           |
| [`mcp-tools.md`](./mcp-tools.md)                                 | Tools from an MCP server, saved once so every run offers the same ones             |
| [`testing.md`](./testing.md)                                     | A scripted model for tests and demos that need no API key                          |
| [`running-tools-at-once.md`](./running-tools-at-once.md)         | Read-only tool calls that run at the same time, and what a handler then sees       |
| [`devtools.md`](./devtools.md)                                   | The web UI as your agent's client, and the `whorl` CLI                             |
| [`secret-key.md`](./secret-key.md)                               | The key file beside the database, what it protects, and keeping it safe            |
| [`devtools-inspector.md`](./devtools-inspector.md)               | The side panel: the run trace, and a model call's request, usage and timing        |
| [`run-report.md`](./run-report.md)                               | One turn's time and full cost, with host records and runs beneath nested           |
| [`host-records.md`](./host-records.md)                           | Recording a tool's outside calls, where the rows go, and erasing them              |
| [`openai.md`](./openai.md)                                       | Running an agent on OpenAI's models, and how they differ from Anthropic's          |
| [`openai-compatible-hosts.md`](./openai-compatible-hosts.md)     | Running an agent on Ollama, LM Studio, vLLM, Groq, OpenRouter or DeepSeek          |

## Run in production

Serve real users, store the log, track cost, and delete data.

| Document                                                             | What it covers                                                                              |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [`hosting.md`](./hosting.md)                                         | The HTTP host, the browser client, and the agent package                                    |
| [`access-control.md`](./access-control.md)                           | Who can see which conversation, the default, and the history list                           |
| [`react.md`](./react.md)                                             | React hooks for a chat page and its history list, and answering a waiting tool call from it |
| [`serving-several-agents.md`](./serving-several-agents.md)           | Naming agents, binding a conversation to one, and one host for several                      |
| [`what-whorl-records.md`](./what-whorl-records.md)                   | What the log holds, what the host keeps, and who enforces a spend cap                       |
| [`deleting-a-conversation.md`](./deleting-a-conversation.md)         | The two-step deletion lifecycle, and what survives it                                       |
| [`postgres.md`](./postgres.md)                                       | The Postgres driver and stores: locks, `LISTEN/NOTIFY`, costs, and tests                    |
| [`running-on-several-machines.md`](./running-on-several-machines.md) | Going from one process to several, and routing a conversation                               |
| [`crash-recovery.md`](./crash-recovery.md)                           | When events reach the disk, and recovering turns a crash cut short                          |
| [`metrics.md`](./metrics.md)                                         | Token counts, timings, and where dollar figures come from                                   |
| [`diagnostics.md`](./diagnostics.md)                                 | What went wrong in a run, sampling, and where records go                                    |
| [`opentelemetry.md`](./opentelemetry.md)                             | Sending each run, model call and tool call to your tracing service                          |

## Evals

Test a change against recorded conversations before it ships.

| Document                 | What it covers                                                        |
| ------------------------ | --------------------------------------------------------------------- |
| [`evals.md`](./evals.md) | Scoring runs, replaying a run, keeping cases, and running experiments |

## Internals

How Whorl works inside, beyond the reading path. Read these to change Whorl or to debug below the API.

| Document                                                           | What it covers                                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [`event-log.md`](./event-log.md)                                   | Who writes the log, who reads it, and what each reader keeps                        |
| [`turn-in-detail.md`](./turn-in-detail.md)                         | Every event one turn writes, in order, and its time limits                          |
| [`conversation.md`](./conversation.md)                             | The message tree, slots, and how state is computed by replay                        |
| [`default-assembly-policy.md`](./default-assembly-policy.md)       | The framework's own assembly policy, rule by rule                                   |
| [`provider-caching.md`](./provider-caching.md)                     | Where the policy marks the cached front of the request, and why                     |
| [`writing-a-provider.md`](./writing-a-provider.md)                 | Connecting a new model API: the renderer, the adapter, and the kit that checks them |
| [`slot-content-trust.md`](./slot-content-trust.md)                 | How slot content is tagged as data, and the notice that explains the tags           |
| [`streaming-and-interruption.md`](./streaming-and-interruption.md) | Delta order, and output the user saw before a response stopped                      |
| [`storage.md`](./storage.md)                                       | The driver interface a host implements, and the SQLite and memory drivers           |
| [`storage-queries.md`](./storage-queries.md)                       | Listing streams, conversations, and tenants, and watching a stream                  |
| [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)     | Reader bookmarks, the deletion gate, and rebuilding a projection                    |
| [`glossary.md`](./glossary.md)                                     | Every Whorl term, defined in one or two sentences                                   |
| [`writing.md`](./writing.md)                                       | How to write a page: six targets and one example per kind of page                   |
| [`decisions/`](./decisions/README.md)                              | Why Whorl works the way it does, one short record per decision                      |

## Reference

The exact shapes: events, content, the context record, and the wire protocol.

| Document                                       | What it covers                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------- |
| [`events-reference.md`](./events-reference.md) | The event envelope, naming, the payload rule, and the consumer contract      |
| [`event-types.md`](./event-types.md)           | Every event type, with notes on the ones whose shape needed a decision       |
| [`content-parts.md`](./content-parts.md)       | How content rides events: blobs, tags, secrets, and the two kinds of hash    |
| [`context-record.md`](./context-record.md)     | The `context.assembled` record, and what makes a rebuild trustworthy         |
| [`client-protocol.md`](./client-protocol.md)   | The wire contract for a client in any language, with its schema and fixtures |
| [`protocol-version.md`](./protocol-version.md) | The version header, the 406 refusal, and when the version goes up            |
| [`reference/api/`](./reference/api/README.md)  | Every exported type and function, one page per package                       |

The API pages are written from the TSDoc comments in the code by `pnpm docs:api`.
Don't edit them by hand. Change the comment in the code, then run `pnpm docs:api`.
`pnpm check` fails when a page does not match the code, and when an exported
symbol has no comment.

## Removed documents

Git history keeps every removed page. Read one with `git show <commit>:docs/<name>`.

- `event-taxonomy.md`: `events-reference.md`, `content-parts.md`, `context-record.md`, `surviving-a-crash.md` (`75dc80a`)
- `storage-driver.md`: `storage.md`, `checkpoints-and-rebuilds.md` (`75dc80a`)
- `conversation-and-context.md`: `conversation.md`, `context-assembly.md` (`75dc80a`)
- `metrics-and-cost.md`: `metrics.md` (`75dc80a`)
- `eval-harness.md`: `evals.md` (`75dc80a`)
- `eval-replay.md` and four other eval pages: `evals.md`, records 0009 to 0014 (`8d6c7a8`)
- `devtools-web-ui.md`: `devtools.md`, records 0015 to 0017 (`8d6c7a8`)
- `diagnostics-sampling.md`: `diagnostics.md`, records 0018 to 0020 (`8d6c7a8`)
- `scaling.md`: `running-on-several-machines.md`, records 0021 and 0022 (`8d6c7a8`)
- `implementation-plan.md`: the build plan, finished (`57b6005`)
- `turn-sequence.md`: `how-a-turn-runs.md` (`57b6005`)
