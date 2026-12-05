# Whorl documentation

Read these in order. Every page opens with a short summary that carries the key points,
and the body explains the rest in plain language.

| #   | Document                                                         | What it covers                                                                 |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | [`start-here.md`](./start-here.md)                               | What whorl is, the package map, the five-minute path, where the project stands |
| 2   | [`how-a-turn-runs.md`](./how-a-turn-runs.md)                     | One message in, one answer out, with every event it writes                     |
| 3   | [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) | A tool result that ends the run with the host's text, and no model step        |
| 4   | [`checking-a-reply.md`](./checking-a-reply.md)                   | A guardrail that checks a step's text before the client sees it                |
| 5   | [`event-log.md`](./event-log.md)                                 | The log, the projections, redaction, and auditing                              |
| 6   | [`deleting-a-conversation.md`](./deleting-a-conversation.md)     | The two-step deletion lifecycle, and what survives it                          |
| 7   | [`events-reference.md`](./events-reference.md)                   | The event envelope, naming, the payload rule, and the consumer contract        |
| 8   | [`event-types.md`](./event-types.md)                             | Every event type, with notes on the ones whose shape needed a decision         |
| 9   | [`content-parts.md`](./content-parts.md)                         | How content rides events: blobs, tags, secrets, and the two kinds of hash      |
| 10  | [`context-record.md`](./context-record.md)                       | The `context.assembled` record, and what makes a rebuild trustworthy           |
| 11  | [`surviving-a-crash.md`](./surviving-a-crash.md)                 | Durability tiers, resume, stalled writers, and races on the head               |
| 12  | [`storage.md`](./storage.md)                                     | The driver interface a host implements, and the SQLite and memory drivers      |
| 13  | [`storage-queries.md`](./storage-queries.md)                     | Listing streams, conversations, and tenants, and watching a stream             |
| 14  | [`postgres.md`](./postgres.md)                                   | The Postgres driver and stores: locks, `LISTEN/NOTIFY`, costs, and tests       |
| 15  | [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)   | Reader bookmarks, the deletion gate, and rebuilding a projection               |
| 16  | [`conversation.md`](./conversation.md)                           | The message tree, slots, and how state is computed by replay                   |
| 17  | [`context-assembly.md`](./context-assembly.md)                   | How the prompt gets built: the purity rule, resolvers, budgets, rendering      |
| 18  | [`default-assembly-policy.md`](./default-assembly-policy.md)     | The framework's own assembly policy, rule by rule                              |
| 19  | [`provider-caching.md`](./provider-caching.md)                   | Where the policy marks the cached front of the request, and why                |
| 20  | [`slot-content-trust.md`](./slot-content-trust.md)               | How slot content is tagged as data, and the notice that explains the tags      |
| 21  | [`metrics.md`](./metrics.md)                                     | Token counts, timings, and where dollar figures come from                      |
| 22  | [`diagnostics.md`](./diagnostics.md)                             | The three inputs, the fault channel, and the host's destination                |
| 23  | [`diagnostics-sampling.md`](./diagnostics-sampling.md)           | Which traces are kept, content as shape only, and derived severity             |
| 24  | [`eval-replay.md`](./eval-replay.md)                             | Replaying a recorded run: the shim, fixtures, impurities, comparing            |
| 25  | [`eval-matching.md`](./eval-matching.md)                         | Matching calls to recordings, miss policy, and marking a departure             |
| 26  | [`eval-scoring.md`](./eval-scoring.md)                           | Scorers, score rows, and reading results                                       |
| 27  | [`eval-datasets.md`](./eval-datasets.md)                         | Capturing cases, and how deletion reaches the copies                           |
| 28  | [`eval-experiments.md`](./eval-experiments.md)                   | Variants, trials, the spend ceiling, and fail-fast                             |
| 29  | [`configuring-an-agent.md`](./configuring-an-agent.md)           | One agent definition, and how whorl-dev, a server, and an eval place it        |
| 30  | [`skills.md`](./skills.md)                                       | Instructions the model loads when a task needs them, and how long they stay    |
| 31  | [`hosting.md`](./hosting.md)                                     | The HTTP host, the browser client, and the agent package                       |
| 32  | [`serving-several-agents.md`](./serving-several-agents.md)       | Naming agents, binding a conversation to one, and one host for several         |
| 33  | [`what-whorl-records.md`](./what-whorl-records.md)               | What the log holds, what the host keeps, and who enforces a spend cap          |
| 34  | [`client-protocol.md`](./client-protocol.md)                     | The wire contract for a client in any language, with its schema and fixtures   |
| 35  | [`protocol-version.md`](./protocol-version.md)                   | The version header, the 406 refusal, and when the version goes up              |
| 36  | [`scaling.md`](./scaling.md)                                     | The ladder from one SQLite file to many nodes, and what swaps                  |
| 37  | [`devtools.md`](./devtools.md)                                   | The dev tools: a function library, an HTTP server, and a CLI                   |
| 38  | [`devtools-web-ui.md`](./devtools-web-ui.md)                     | The web UI as your agent's client, and what each view shows                    |
| 39  | [`devtools-inspector.md`](./devtools-inspector.md)               | The side panel: the run trace, and a model call's request, usage and timing    |
| 40  | [`run-report.md`](./run-report.md)                               | One turn's time and full cost, with host records and runs beneath nested       |

## Removed documents

Seven documents left `docs/` during the reorganization, and git history keeps them all:

- `event-taxonomy.md` was split into four pages, so each topic could be read on its own:
  [`events-reference.md`](./events-reference.md),
  [`content-parts.md`](./content-parts.md), [`context-record.md`](./context-record.md),
  and [`surviving-a-crash.md`](./surviving-a-crash.md). Read the final text with
  `git show 75dc80a:docs/event-taxonomy.md`.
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
