# Whorl documentation

The pages are grouped by what you are doing. If you are new to Whorl, read the five
pages of the reading path below in order. Together they explain what Whorl is and how it
works, in about 6,500 words. Then [`user-guide.md`](./user-guide.md) walks you through
building an agent. Every page opens with a short summary that carries the key points.
[`glossary.md`](./glossary.md) defines the words Whorl uses.

## Learn how Whorl works

| Step | Document                                               | What it covers                                                     |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| 1    | [`start-here.md`](./start-here.md)                     | What Whorl is, the one idea behind it, a five-minute try, packages |
| 2    | [`how-a-turn-runs.md`](./how-a-turn-runs.md)           | One message in, one answer out, with every event it writes         |
| 3    | [`context-assembly.md`](./context-assembly.md)         | How the prompt is built for each model call                        |
| 4    | [`surviving-a-crash.md`](./surviving-a-crash.md)       | What is stored, and how a conversation survives a crash            |
| 5    | [`seeing-what-happened.md`](./seeing-what-happened.md) | The dev tools, the run report, cost, diagnostics and audit         |

## Build an agent

Write the agent, give it tools and state, and run it on your machine.

| Document                                                         | What it covers                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`user-guide.md`](./user-guide.md)                               | From an empty folder to a running agent, then tools, slots, a guardrail and skills |
| [`configuring-an-agent.md`](./configuring-an-agent.md)           | One agent definition, and how whorl-dev, a server, and an eval place it            |
| [`skills.md`](./skills.md)                                       | Instructions the model loads when a task needs them, and how long they stay        |
| [`checking-a-reply.md`](./checking-a-reply.md)                   | A guardrail that checks a step's text before the client sees it                    |
| [`step-settings.md`](./step-settings.md)                         | Picking the model, tools and system prompt for each step of a turn                 |
| [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) | A tool result that ends the run with the host's text, and no model step            |
| [`devtools.md`](./devtools.md)                                   | The web UI as your agent's client, and the `whorl` CLI                             |
| [`devtools-inspector.md`](./devtools-inspector.md)               | The side panel: the run trace, and a model call's request, usage and timing        |
| [`run-report.md`](./run-report.md)                               | One turn's time and full cost, with host records and runs beneath nested           |
| [`host-records.md`](./host-records.md)                           | Recording a tool's outside calls, where the rows go, and erasing them              |

## Run in production

Serve real users, store the log, track cost, and delete data.

| Document                                                             | What it covers                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`hosting.md`](./hosting.md)                                         | The HTTP host, the browser client, and the agent package                 |
| [`serving-several-agents.md`](./serving-several-agents.md)           | Naming agents, binding a conversation to one, and one host for several   |
| [`what-whorl-records.md`](./what-whorl-records.md)                   | What the log holds, what the host keeps, and who enforces a spend cap    |
| [`deleting-a-conversation.md`](./deleting-a-conversation.md)         | The two-step deletion lifecycle, and what survives it                    |
| [`postgres.md`](./postgres.md)                                       | The Postgres driver and stores: locks, `LISTEN/NOTIFY`, costs, and tests |
| [`running-on-several-machines.md`](./running-on-several-machines.md) | Going from one process to several, and routing a conversation            |
| [`metrics.md`](./metrics.md)                                         | Token counts, timings, and where dollar figures come from                |
| [`diagnostics.md`](./diagnostics.md)                                 | What went wrong in a run, sampling, and where records go                 |

## Evals

Test a change against recorded conversations before it ships.

| Document                 | What it covers                                                        |
| ------------------------ | --------------------------------------------------------------------- |
| [`evals.md`](./evals.md) | Scoring runs, replaying a run, keeping cases, and running experiments |

## Internals

How Whorl works inside, beyond the reading path. Read these to change Whorl or to debug below the API.

| Document                                                           | What it covers                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| [`event-log.md`](./event-log.md)                                   | Who writes the log, who reads it, and what each reader keeps              |
| [`conversation.md`](./conversation.md)                             | The message tree, slots, and how state is computed by replay              |
| [`default-assembly-policy.md`](./default-assembly-policy.md)       | The framework's own assembly policy, rule by rule                         |
| [`provider-caching.md`](./provider-caching.md)                     | Where the policy marks the cached front of the request, and why           |
| [`slot-content-trust.md`](./slot-content-trust.md)                 | How slot content is tagged as data, and the notice that explains the tags |
| [`streaming-and-interruption.md`](./streaming-and-interruption.md) | Delta order, and output the user saw before a response stopped            |
| [`storage.md`](./storage.md)                                       | The driver interface a host implements, and the SQLite and memory drivers |
| [`storage-queries.md`](./storage-queries.md)                       | Listing streams, conversations, and tenants, and watching a stream        |
| [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)     | Reader bookmarks, the deletion gate, and rebuilding a projection          |
| [`glossary.md`](./glossary.md)                                     | Every Whorl term, defined in one or two sentences                         |
| [`decisions/`](./decisions/README.md)                              | Why Whorl works the way it does, one short record per decision            |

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

These documents left `docs/`, and git history keeps them all. Read any of them with
`git show <commit>:docs/<name>`.

- `event-taxonomy.md` was split into four pages, so each topic could be read on its own:
  [`events-reference.md`](./events-reference.md),
  [`content-parts.md`](./content-parts.md), [`context-record.md`](./context-record.md),
  and [`surviving-a-crash.md`](./surviving-a-crash.md). The streaming part of the last
  page later moved to [`streaming-and-interruption.md`](./streaming-and-interruption.md).
  Read the final text with `git show 75dc80a:docs/event-taxonomy.md`.
- `storage-driver.md` was split into [`storage.md`](./storage.md) and
  [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md). Read the final text
  with `git show 75dc80a:docs/storage-driver.md`.
- `conversation-and-context.md` was split into [`conversation.md`](./conversation.md)
  and [`context-assembly.md`](./context-assembly.md). Read the final text with
  `git show 75dc80a:docs/conversation-and-context.md`.
- `metrics-and-cost.md` was rewritten as [`metrics.md`](./metrics.md), matching the
  package name. Read the final text with `git show 75dc80a:docs/metrics-and-cost.md`.
- `eval-harness.md` was split into four pages, which later became
  [`evals.md`](./evals.md). Read the final text with
  `git show 75dc80a:docs/eval-harness.md`.
- `eval-replay.md`, `eval-matching.md`, `eval-scoring.md`, `eval-datasets.md` and
  `eval-experiments.md` were mostly design. They became [`evals.md`](./evals.md) and
  decision records 0009 to 0014. Read the final text with `git show 8d6c7a8:docs/<name>`.
- `devtools-web-ui.md` was folded into [`devtools.md`](./devtools.md), with decision
  records 0015 to 0017. Read the final text with `git show 8d6c7a8:docs/devtools-web-ui.md`.
- `diagnostics-sampling.md` was folded into [`diagnostics.md`](./diagnostics.md), with
  decision records 0018 to 0020. Read the final text with
  `git show 8d6c7a8:docs/diagnostics-sampling.md`.
- `scaling.md` became
  [`running-on-several-machines.md`](./running-on-several-machines.md) and decision
  records 0021 and 0022. Read the final text with `git show 8d6c7a8:docs/scaling.md`.
- `implementation-plan.md` was the build plan and became a historical record once all
  seven stages shipped. Its "what each stage settled" sections were mined into the
  current docs. Read the final text with `git show 57b6005:docs/implementation-plan.md`.
- `turn-sequence.md` described an early no-tools stage of the code and was replaced by
  [`how-a-turn-runs.md`](./how-a-turn-runs.md). Read the final text with
  `git show 57b6005:docs/turn-sequence.md`.
