# Whorl documentation

Read these in order. Every page opens with a short summary that carries the key points,
and the body explains the rest in plain language.

| #   | Document                                                         | What it covers                                                                 |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | [`start-here.md`](./start-here.md)                               | What whorl is, the package map, the five-minute path, where the project stands |
| 2   | [`how-a-turn-runs.md`](./how-a-turn-runs.md)                     | One message in, one answer out, with every event it writes                     |
| 3   | [`ending-a-turn-from-a-tool.md`](./ending-a-turn-from-a-tool.md) | A tool result that ends the run with the host's text, and no model step        |
| 4   | [`event-log.md`](./event-log.md)                                 | The log, the projections, redaction, and auditing                              |
| 5   | [`deleting-a-conversation.md`](./deleting-a-conversation.md)     | The two-step deletion lifecycle, and what survives it                          |
| 6   | [`events-reference.md`](./events-reference.md)                   | The event envelope, naming, the payload rule, and the consumer contract        |
| 7   | [`event-types.md`](./event-types.md)                             | Every event type, with notes on the ones whose shape needed a decision         |
| 8   | [`content-parts.md`](./content-parts.md)                         | How content rides events: blobs, tags, secrets, and the two kinds of hash      |
| 9   | [`context-record.md`](./context-record.md)                       | The `context.assembled` record, and what makes a rebuild trustworthy           |
| 10  | [`surviving-a-crash.md`](./surviving-a-crash.md)                 | Durability tiers, resume, stalled writers, and races on the head               |
| 11  | [`storage.md`](./storage.md)                                     | The driver interface a host implements, and the SQLite and memory drivers      |
| 12  | [`storage-queries.md`](./storage-queries.md)                     | Listing streams, conversations, and tenants, and watching a stream             |
| 13  | [`postgres.md`](./postgres.md)                                   | The Postgres driver and stores: locks, `LISTEN/NOTIFY`, costs, and tests       |
| 14  | [`checkpoints-and-rebuilds.md`](./checkpoints-and-rebuilds.md)   | Reader bookmarks, the deletion gate, and rebuilding a projection               |
| 15  | [`conversation.md`](./conversation.md)                           | The message tree, slots, and how state is computed by replay                   |
| 16  | [`context-assembly.md`](./context-assembly.md)                   | How the prompt gets built: the purity rule, resolvers, budgets, rendering      |
| 17  | [`default-assembly-policy.md`](./default-assembly-policy.md)     | The framework's own assembly policy, rule by rule                              |
| 18  | [`metrics.md`](./metrics.md)                                     | Token counts, timings, and where dollar figures come from                      |
| 19  | [`diagnostics.md`](./diagnostics.md)                             | The three inputs, the fault channel, and the host's destination                |
| 20  | [`diagnostics-sampling.md`](./diagnostics-sampling.md)           | Which traces are kept, content as shape only, and derived severity             |
| 21  | [`eval-replay.md`](./eval-replay.md)                             | Replaying a recorded run: the shim, fixtures, impurities, comparing            |
| 22  | [`eval-matching.md`](./eval-matching.md)                         | Matching calls to recordings, miss policy, and marking a departure             |
| 23  | [`eval-scoring.md`](./eval-scoring.md)                           | Scorers, score rows, and reading results                                       |
| 24  | [`eval-datasets.md`](./eval-datasets.md)                         | Capturing cases, and how deletion reaches the copies                           |
| 25  | [`eval-experiments.md`](./eval-experiments.md)                   | Variants, trials, the spend ceiling, and fail-fast                             |
| 26  | [`hosting.md`](./hosting.md)                                     | The HTTP host, the browser client, and the agent package                       |
| 27  | [`serving-several-agents.md`](./serving-several-agents.md)       | Naming agents, binding a conversation to one, and one host for several         |
| 28  | [`what-whorl-records.md`](./what-whorl-records.md)               | What the log holds, what the host keeps, and who enforces a spend cap          |
| 29  | [`client-protocol.md`](./client-protocol.md)                     | The wire contract for a client in any language, with its schema and fixtures   |
| 30  | [`protocol-version.md`](./protocol-version.md)                   | The version header, the 406 refusal, and when the version goes up              |
| 31  | [`scaling.md`](./scaling.md)                                     | The ladder from one SQLite file to many nodes, and what swaps                  |
| 32  | [`devtools.md`](./devtools.md)                                   | The dev tools: a function library, an HTTP server, and a CLI                   |
| 33  | [`devtools-web-ui.md`](./devtools-web-ui.md)                     | The web UI as your agent's client, and what each view shows                    |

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
