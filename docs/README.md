# Whorl documentation

The pages are grouped by what you are doing. Start with [`start-here.md`](./start-here.md)
to learn what whorl is, then [`user-guide.md`](./user-guide.md) to build an agent on it.
Every page opens with a short summary that carries the key points, and the body explains
the rest in plain language.

## Build an agent

Write the agent, give it tools and state, and run it on your machine.

| Document                                                         | What it covers                                                                     |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`user-guide.md`](./user-guide.md)                               | From an empty folder to a running agent, then tools, slots, a guardrail and skills |
| [`configuring-an-agent.md`](./configuring-an-agent.md)           | One agent definition, and how whorl-dev, a server, and an eval place it            |
| [`skills.md`](./skills.md)                                       | Instructions the model loads when a task needs them, and how long they stay        |
| [`checking-a-reply.md`](./checking-a-reply.md)                   | A guardrail that checks a step's text before the client sees it                    |
| [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) | A tool result that ends the run with the host's text, and no model step            |
| [`devtools.md`](./devtools.md)                                   | The dev tools: a function library, an HTTP server, and a CLI                       |
| [`devtools-web-ui.md`](./devtools-web-ui.md)                     | The web UI as your agent's client, and what each view shows                        |
| [`devtools-inspector.md`](./devtools-inspector.md)               | The side panel: the run trace, and a model call's request, usage and timing        |
| [`run-report.md`](./run-report.md)                               | One turn's time and full cost, with host records and runs beneath nested           |
| [`host-records.md`](./host-records.md)                           | Recording a tool's outside calls, where the rows go, and erasing them              |

## Run in production

Serve real users, store the log, track cost, and delete data.

| Document                                                     | What it covers                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| [`hosting.md`](./hosting.md)                                 | The HTTP host, the browser client, and the agent package                 |
| [`serving-several-agents.md`](./serving-several-agents.md)   | Naming agents, binding a conversation to one, and one host for several   |
| [`what-whorl-records.md`](./what-whorl-records.md)           | What the log holds, what the host keeps, and who enforces a spend cap    |
| [`deleting-a-conversation.md`](./deleting-a-conversation.md) | The two-step deletion lifecycle, and what survives it                    |
| [`postgres.md`](./postgres.md)                               | The Postgres driver and stores: locks, `LISTEN/NOTIFY`, costs, and tests |
| [`scaling.md`](./scaling.md)                                 | The ladder from one SQLite file to many nodes, and what swaps            |
| [`metrics.md`](./metrics.md)                                 | Token counts, timings, and where dollar figures come from                |
| [`diagnostics.md`](./diagnostics.md)                         | The three inputs, the fault channel, and the host's destination          |
| [`diagnostics-sampling.md`](./diagnostics-sampling.md)       | Which traces are kept, content as shape only, and derived severity       |

## Evals

Test a change against recorded conversations before it ships.

| Document                                       | What it covers                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------- |
| [`eval-replay.md`](./eval-replay.md)           | Replaying a recorded run: the shim, fixtures, impurities, comparing |
| [`eval-matching.md`](./eval-matching.md)       | Matching calls to recordings, miss policy, and marking a departure  |
| [`eval-scoring.md`](./eval-scoring.md)         | Scorers, score rows, and reading results                            |
| [`eval-datasets.md`](./eval-datasets.md)       | Capturing cases, and how deletion reaches the copies                |
| [`eval-experiments.md`](./eval-experiments.md) | Variants, trials, the spend ceiling, and fail-fast                  |

## Internals

How whorl works inside. Read these to change whorl or to debug below the API.

| Document                                                           | What it covers                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| [`start-here.md`](./start-here.md)                                 | What whorl is, the package map, the five-minute path, where the project stands |
| [`how-a-turn-runs.md`](./how-a-turn-runs.md)                       | One message in, one answer out, with every event it writes                     |
| [`event-log.md`](./event-log.md)                                   | Who writes the log, who reads it, and what each reader keeps                   |
| [`conversation.md`](./conversation.md)                             | The message tree, slots, and how state is computed by replay                   |
| [`context-assembly.md`](./context-assembly.md)                     | How the prompt gets built: the purity rule, resolvers, budgets, rendering      |
| [`default-assembly-policy.md`](./default-assembly-policy.md)       | The framework's own assembly policy, rule by rule                              |
| [`provider-caching.md`](./provider-caching.md)                     | Where the policy marks the cached front of the request, and why                |
| [`slot-content-trust.md`](./slot-content-trust.md)                 | How slot content is tagged as data, and the notice that explains the tags      |
| [`surviving-a-crash.md`](./surviving-a-crash.md)                   | Durability tiers, resume, stalled writers, and races on the head               |
| [`streaming-and-interruption.md`](./streaming-and-interruption.md) | Delta order, and output the user saw before a response stopped                 |
| [`storage.md`](./storage.md)                                       | The driver interface a host implements, and the SQLite and memory drivers      |
| [`storage-queries.md`](./storage-queries.md)                       | Listing streams, conversations, and tenants, and watching a stream             |
| [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)     | Reader bookmarks, the deletion gate, and rebuilding a projection               |
| [`decisions/`](./decisions/README.md)                              | Why Whorl works the way it does, one short record per decision                 |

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

## Removed documents

Seven documents left `docs/` during the reorganization, and git history keeps them all:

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
- `eval-harness.md` was split into [`eval-replay.md`](./eval-replay.md),
  [`eval-scoring.md`](./eval-scoring.md), [`eval-datasets.md`](./eval-datasets.md), and
  [`eval-experiments.md`](./eval-experiments.md). Read the final text with
  `git show 75dc80a:docs/eval-harness.md`.
- `implementation-plan.md` was the build plan and became a historical record once all
  seven stages shipped. Its "what each stage settled" sections were mined into the
  current docs. Read the final text with `git show 57b6005:docs/implementation-plan.md`.
- `turn-sequence.md` described an early no-tools stage of the code and was replaced by
  [`how-a-turn-runs.md`](./how-a-turn-runs.md). Read the final text with
  `git show 57b6005:docs/turn-sequence.md`.
