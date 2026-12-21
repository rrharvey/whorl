# Decision records

This folder holds Whorl's decision records. A decision record is a short page that says
what Whorl decided, why, and which options lost. The other pages in `docs/` describe what
Whorl does today, with at most a sentence of reason beside each rule. The full argument
lives here, so a reader learning how Whorl works does not have to wade through it.

Read a record when you want to know why Whorl works the way it does, or before you
change something a record covers. A record tells you which problem the choice solved, so
you can tell whether a change would bring that problem back.

Records are numbered in the order they were written. A record is never rewritten to match
a new choice. When a decision changes, a new record replaces it, and the old record's
status changes to "superseded by" the new one. The old reasoning stays readable, and the
docs describe only the current choice.

## The format

Each record stays under about 350 words and has these parts:

- **Title:** the decision, stated as what Whorl does.
- **Status:** accepted, or superseded by a later record. The line also says when and
  where the record came from.
- **Context:** the problem, in plain words.
- **Decision:** what Whorl does.
- **Consequences:** what follows, good and bad.
- **Options rejected:** each option with the reason it lost. A record lists only options
  that were actually weighed.

To add a record, copy the newest one, take the next number, and add a line to the index
below. Link the record from the page that describes the behavior.

## Index

<<<<<<< HEAD

| Record                                                                           | Decision                                                                         |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [0001](./0001-one-log-every-record-is-a-view.md)                                 | One log, and every other record is a view built from it                          |
| [0002](./0002-one-writer-per-stream.md)                                          | One writer per stream, enforced by the storage driver                            |
| [0003](./0003-streamed-text-stays-out-of-the-log.md)                             | Streamed text goes to clients only, never to the log                             |
| [0004](./0004-redact-on-the-way-out.md)                                          | The log keeps everything, and readers strip what they pass on                    |
| [0005](./0005-audit-scope-is-a-filter.md)                                        | Audit scope is a versioned filter over the log                                   |
| [0006](./0006-record-intent-before-an-effect.md)                                 | Record the intent on disk before a tool's outside effect                         |
| [0007](./0007-blobs-live-and-die-with-their-conversation.md)                     | Blobs are removed only with their conversation                                   |
| [0008](./0008-resume-from-a-position-per-stream.md)                              | A client resumes from one position per stream                                    |
| [0009](./0009-no-tool-runs-during-a-replay.md)                                   | No tool runs during a replay                                                     |
| [0010](./0010-mark-divergence-after-the-fact.md)                                 | A replay's departure is marked afterwards, never policed                         |
| [0011](./0011-scores-are-rows-not-events.md)                                     | Scores are rows, not events                                                      |
| [0012](./0012-cases-copy-content-and-a-sweep-erases-them.md)                     | Cases copy their content, and a sweep erases them                                |
| [0013](./0013-experiments-need-a-spend-ceiling.md)                               | Experiments need a spend ceiling, read between trials                            |
| [0014](./0014-a-variant-is-a-closed-change-over-the-baseline.md)                 | A variant is a closed change over the baseline                                   |
| [0015](./0015-one-function-library-two-front-ends.md)                            | One function library, with the server and the CLI as thin front ends             |
| [0016](./0016-a-second-server-for-the-dev-tools.md)                              | The dev tools run their own server                                               |
| [0017](./0017-the-dev-tools-server-is-a-host.md)                                 | The dev tools server is an ordinary host                                         |
| [0018](./0018-diagnostics-keeps-nothing.md)                                      | Diagnostics keeps nothing, and never holds up a deletion                         |
| [0019](./0019-sample-by-trace-and-keep-every-fault.md)                           | Sample by trace, and keep every fault                                            |
| [0020](./0020-diagnostics-sends-shape-never-content.md)                          | Diagnostics sends the shape of content, never the content                        |
| [0021](./0021-a-wake-is-a-hint-never-data.md)                                    | A wake-up is a hint, never data                                                  |
| [0022](./0022-the-log-is-stored-in-a-database-not-a-broker.md)                   | The log is stored in a database, never a message broker                          |
| [0023](./0023-append-is-durable-in-one-call.md)                                  | A driver's append is durable when it returns                                     |
| [0024](./0024-the-epoch-is-a-number-checked-for-equality.md)                     | The epoch is a number, and a write must match it exactly                         |
| [0025](./0025-the-sqlite-driver-keeps-one-file.md)                               | The SQLite driver keeps every conversation in one file                           |
| [0026](./0026-deletion-waits-for-a-register-of-readers.md)                       | Deletion waits for a register of readers, with no default and no force flag      |
| [0027](./0027-each-run-has-its-own-sequence.md)                                  | Each run has its own stream and its own sequence                                 |
| [0028](./0028-commands-carry-the-expected-head.md)                               | Commands carry the head they expect                                              |
| [0029](./0029-messages-are-stored-in-whorls-own-shape.md)                        | Messages are stored in Whorl's own shape                                         |
| [0030](./0030-slot-state-is-replayed-along-the-path.md)                          | Slot state is replayed along the path, with Whorl's own reducer                  |
| [0031](./0031-slot-content-goes-out-as-tagged-data.md)                           | Slot content goes out as tagged data, written by the policy                      |
| [0032](./0032-the-record-holds-the-prompt-and-tools-in-full.md)                  | The context record holds the prompt and the tools in full                        |
| [0033](./0033-assembly-decides-then-renders.md)                                  | Assembly decides first, renders second, and records its choices                  |
| [0034](./0034-the-cache-mark-follows-this-steps-layout.md)                       | The cache mark follows only this step's layout                                   |
| [0035](./0035-events-have-two-scopes.md)                                         | Events have two scopes, and no stand-in session run                              |
| [0036](./0036-event-names-use-a-closed-set-of-verbs.md)                          | Event names end in a verb from a closed set                                      |
| [0037](./0037-records-hold-stand-in-ids.md)                                      | Records hold stand-in ids, and erasure deletes the host's mapping                |
| [0038](./0038-untagged-content-is-sensitive.md)                                  | Untagged content is sensitive, and tags say what content is                      |
| [0039](./0039-cost-is-derived-from-tokens.md)                                    | Events record tokens, and cost is worked out from a price sheet                  |
| [0040](./0040-the-host-records-what-a-tool-spends.md)                            | The host records what a tool spends                                              |
| [0041](./0041-the-host-closes-abandoned-requests.md)                             | The host closes requests left open by a dead process                             |
| [0042](./0042-the-host-owns-retention-and-rollups.md)                            | The host decides retention and summaries for metrics                             |
| [0043](./0043-the-inspector-shows-the-records-own-words.md)                      | The inspector shows the record's own words                                       |
| [0044](./0044-a-strict-tools-schema-is-checked-for-closed-objects.md)            | A strict tool's schema is checked for closed objects when it is defined          |
| [0045](./0045-guardrails-run-as-an-ordered-chain.md)                             | Several guardrails run as an ordered chain, and a replace ends it                |
| [0046](./0046-a-guardrail-retry-sends-a-note-never-the-draft.md)                 | A guardrail's retry sends the model a note, never its rejected draft             |
| [0047](./0047-a-guardrail-checks-a-tools-ending-only-when-it-opts-in.md)         | A guardrail checks a tool's ending only when it opts in                          |
| [0048](./0048-tools-run-at-once-only-when-they-opt-in.md)                        | Tool calls run at the same time only when each tool opts in                      |
| [0049](./0049-the-inspector-is-one-outline.md)                                   | The inspector is one outline of every run, with every recorded field on it       |
| [0050](./0050-archive-is-an-event-and-changes-only-listing.md)                   | Archive is an event, and it changes only listing                                 |
| [0051](./0051-whorl-dev-finds-the-key-beside-its-database.md)                    | whorl-dev finds the secret key beside the database it opens                      |
| [0052](./0052-a-skill-holds-tools-back-until-it-loads.md)                        | A skill holds tools back until it loads, worked out from the conversation        |
| [0053](./0053-openai-runs-on-the-responses-api.md)                               | OpenAI runs on the Responses API, with nothing stored at OpenAI                  |
| [0054](./0054-tools-take-a-standard-schema-through-types-alone.md)               | Tools take a Standard Schema, through types alone                                |
| [0055](./0055-whorl-ships-as-six-packages.md)                                    | Whorl ships as six packages, with one entry per part                             |
| [0056](./0056-whorl-is-written-in-typescript.md)                                 | Whorl is written in TypeScript, and other languages join through the log         |
| [0057](./0057-exports-carry-a-stability-tier.md)                                 | Exports carry a stability tier: stable, advanced or internal                     |
| [0058](./0058-older-databases-are-migrated-in-place.md)                          | Older databases are migrated in place when they open                             |
| [0059](./0059-packages-are-published-to-npm.md)                                  | Packages are published to the public npm registry                                |
| [0060](./0060-releases-are-staged-and-approved.md)                               | Releases are staged on npm and approved with 2FA                                 |
| [0061](./0061-openai-compatible-hosts-run-on-chat-completions.md)                | Other OpenAI-style hosts run on a Chat Completions provider                      |
| [0062](./0062-a-call-that-needs-approval-pauses-before-it-starts.md)             | A call that needs approval pauses the run before it starts                       |
| [0063](./0063-mcp-tools-are-listed-once-and-treated-as-effectful.md)             | MCP tools are listed once, and run as effectful until the host says otherwise    |
| [0064](./0064-a-step-can-require-a-reply-that-matches-a-schema.md)               | A step can require a reply that matches a schema                                 |
| [0065](./0065-the-http-host-is-same-origin-by-default.md)                        | The HTTP host is same-origin by default, and names the origins it allows         |
| [0066](./0066-a-host-recovers-every-run-a-crash-left-open.md)                    | A host recovers every run a crash left open, and ends it unless told to carry on |
| =======                                                                          |
| Record                                                                           | Decision                                                                         |
| -------------------------------------------------------------------------------- | -----------------------------------------------------------------------------    |
| [0001](./0001-one-log-every-record-is-a-view.md)                                 | One log, and every other record is a view built from it                          |
| [0002](./0002-one-writer-per-stream.md)                                          | One writer per stream, enforced by the storage driver                            |
| [0003](./0003-streamed-text-stays-out-of-the-log.md)                             | Streamed text goes to clients only, never to the log                             |
| [0004](./0004-redact-on-the-way-out.md)                                          | The log keeps everything, and readers strip what they pass on                    |
| [0005](./0005-audit-scope-is-a-filter.md)                                        | Audit scope is a versioned filter over the log                                   |
| [0006](./0006-record-intent-before-an-effect.md)                                 | Record the intent on disk before a tool's outside effect                         |
| [0007](./0007-blobs-live-and-die-with-their-conversation.md)                     | Blobs are removed only with their conversation                                   |
| [0008](./0008-resume-from-a-position-per-stream.md)                              | A client resumes from one position per stream                                    |
| [0009](./0009-no-tool-runs-during-a-replay.md)                                   | No tool runs during a replay                                                     |
| [0010](./0010-mark-divergence-after-the-fact.md)                                 | A replay's departure is marked afterwards, never policed                         |
| [0011](./0011-scores-are-rows-not-events.md)                                     | Scores are rows, not events                                                      |
| [0012](./0012-cases-copy-content-and-a-sweep-erases-them.md)                     | Cases copy their content, and a sweep erases them                                |
| [0013](./0013-experiments-need-a-spend-ceiling.md)                               | Experiments need a spend ceiling, read between trials                            |
| [0014](./0014-a-variant-is-a-closed-change-over-the-baseline.md)                 | A variant is a closed change over the baseline                                   |
| [0015](./0015-one-function-library-two-front-ends.md)                            | One function library, with the server and the CLI as thin front ends             |
| [0016](./0016-a-second-server-for-the-dev-tools.md)                              | The dev tools run their own server                                               |
| [0017](./0017-the-dev-tools-server-is-a-host.md)                                 | The dev tools server is an ordinary host                                         |
| [0018](./0018-diagnostics-keeps-nothing.md)                                      | Diagnostics keeps nothing, and never holds up a deletion                         |
| [0019](./0019-sample-by-trace-and-keep-every-fault.md)                           | Sample by trace, and keep every fault                                            |
| [0020](./0020-diagnostics-sends-shape-never-content.md)                          | Diagnostics sends the shape of content, never the content                        |
| [0021](./0021-a-wake-is-a-hint-never-data.md)                                    | A wake-up is a hint, never data                                                  |
| [0022](./0022-the-log-is-stored-in-a-database-not-a-broker.md)                   | The log is stored in a database, never a message broker                          |
| [0023](./0023-append-is-durable-in-one-call.md)                                  | A driver's append is durable when it returns                                     |
| [0024](./0024-the-epoch-is-a-number-checked-for-equality.md)                     | The epoch is a number, and a write must match it exactly                         |
| [0025](./0025-the-sqlite-driver-keeps-one-file.md)                               | The SQLite driver keeps every conversation in one file                           |
| [0026](./0026-deletion-waits-for-a-register-of-readers.md)                       | Deletion waits for a register of readers, with no default and no force flag      |
| [0027](./0027-each-run-has-its-own-sequence.md)                                  | Each run has its own stream and its own sequence                                 |
| [0028](./0028-commands-carry-the-expected-head.md)                               | Commands carry the head they expect                                              |
| [0029](./0029-messages-are-stored-in-whorls-own-shape.md)                        | Messages are stored in Whorl's own shape                                         |
| [0030](./0030-slot-state-is-replayed-along-the-path.md)                          | Slot state is replayed along the path, with Whorl's own reducer                  |
| [0031](./0031-slot-content-goes-out-as-tagged-data.md)                           | Slot content goes out as tagged data, written by the policy                      |
| [0032](./0032-the-record-holds-the-prompt-and-tools-in-full.md)                  | The context record holds the prompt and the tools in full                        |
| [0033](./0033-assembly-decides-then-renders.md)                                  | Assembly decides first, renders second, and records its choices                  |
| [0034](./0034-the-cache-mark-follows-this-steps-layout.md)                       | The cache mark follows only this step's layout                                   |
| [0035](./0035-events-have-two-scopes.md)                                         | Events have two scopes, and no stand-in session run                              |
| [0036](./0036-event-names-use-a-closed-set-of-verbs.md)                          | Event names end in a verb from a closed set                                      |
| [0037](./0037-records-hold-stand-in-ids.md)                                      | Records hold stand-in ids, and erasure deletes the host's mapping                |
| [0038](./0038-untagged-content-is-sensitive.md)                                  | Untagged content is sensitive, and tags say what content is                      |
| [0039](./0039-cost-is-derived-from-tokens.md)                                    | Events record tokens, and cost is worked out from a price sheet                  |
| [0040](./0040-the-host-records-what-a-tool-spends.md)                            | The host records what a tool spends                                              |
| [0041](./0041-the-host-closes-abandoned-requests.md)                             | The host closes requests left open by a dead process                             |
| [0042](./0042-the-host-owns-retention-and-rollups.md)                            | The host decides retention and summaries for metrics                             |
| [0043](./0043-the-inspector-shows-the-records-own-words.md)                      | The inspector shows the record's own words                                       |
| [0044](./0044-a-strict-tools-schema-is-checked-for-closed-objects.md)            | A strict tool's schema is checked for closed objects when it is defined          |
| [0045](./0045-guardrails-run-as-an-ordered-chain.md)                             | Several guardrails run as an ordered chain, and a replace ends it                |
| [0046](./0046-a-guardrail-retry-sends-a-note-never-the-draft.md)                 | A guardrail's retry sends the model a note, never its rejected draft             |
| [0047](./0047-a-guardrail-checks-a-tools-ending-only-when-it-opts-in.md)         | A guardrail checks a tool's ending only when it opts in                          |
| [0048](./0048-tools-run-at-once-only-when-they-opt-in.md)                        | Tool calls run at the same time only when each tool opts in                      |
| [0049](./0049-the-inspector-is-one-outline.md)                                   | The inspector is one outline of every run, with every recorded field on it       |
| [0050](./0050-archive-is-an-event-and-changes-only-listing.md)                   | Archive is an event, and it changes only listing                                 |
| [0051](./0051-whorl-dev-finds-the-key-beside-its-database.md)                    | whorl-dev finds the secret key beside the database it opens                      |
| [0052](./0052-a-skill-holds-tools-back-until-it-loads.md)                        | A skill holds tools back until it loads, worked out from the conversation        |
| [0053](./0053-openai-runs-on-the-responses-api.md)                               | OpenAI runs on the Responses API, with nothing stored at OpenAI                  |
| [0054](./0054-tools-take-a-standard-schema-through-types-alone.md)               | Tools take a Standard Schema, through types alone                                |
| [0055](./0055-whorl-ships-as-six-packages.md)                                    | Whorl ships as six packages, with one entry per part                             |
| [0056](./0056-whorl-is-written-in-typescript.md)                                 | Whorl is written in TypeScript, and other languages join through the log         |
| [0057](./0057-exports-carry-a-stability-tier.md)                                 | Exports carry a stability tier: stable, advanced or internal                     |
| [0058](./0058-older-databases-are-migrated-in-place.md)                          | Older databases are migrated in place when they open                             |
| [0059](./0059-packages-are-published-to-npm.md)                                  | Packages are published to the public npm registry                                |
| [0060](./0060-releases-are-staged-and-approved.md)                               | Releases are staged on npm and approved with 2FA                                 |
| [0061](./0061-openai-compatible-hosts-run-on-chat-completions.md)                | Other OpenAI-style hosts run on a Chat Completions provider                      |
| [0062](./0062-a-call-that-needs-approval-pauses-before-it-starts.md)             | A call that needs approval pauses the run before it starts                       |
| [0063](./0063-mcp-tools-are-listed-once-and-treated-as-effectful.md)             | MCP tools are listed once, and run as effectful until the host says otherwise    |
| [0064](./0064-a-step-can-require-a-reply-that-matches-a-schema.md)               | A step can require a reply that matches a schema                                 |
| [0065](./0065-the-http-host-is-same-origin-by-default.md)                        | The HTTP host is same-origin by default, and names the origins it allows         |
| [0068](./0068-a-turn-a-model-call-and-a-tool-call-can-each-have-a-time-limit.md) | A turn, a model call and a tool call can each have a time limit                  |

> > > > > > > origin/main
