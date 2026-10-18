# Scoring runs

A scorer takes one run's durable log and says one thing about it: did it call the
required tool, how many steps did it take, does its configuration match what the
experiment declared. Scorers are projections, the same kind of reader audit is, and they
work on any recorded run, production or replay. Point a scorer set at yesterday's
production traffic and scoring is the whole product, no replay machinery involved. That
is mode 0, and it is why scoring shipped first.

Each score lands as a row in the eval store, never as an event on the scored run's log,
because scoring happens later and possibly repeatedly, and must not reopen a finished
run's stream. Re-scoring is append-only: a new scorer version writes new rows and old
scores stand, so a report pins a scorer and its version exactly the way a rebuild pins
recipe versions.

Scorers read structure, trajectory, and the context record, and no content at all: no
message text, no tool arguments, no system prompt. That is the same rule the metrics
projection follows, and it is why a scorer needs no tag policy and no blob reads.
Model-graded scoring is not built ([#68](https://github.com/rrharvey/whorl/issues/68)).

## A row, not an event

The score's shape is `{ scorerId, scorerVersion, caseRef, experimentRef?, value,
passed?, judgeRunId? }`. The design once called this a `score.evaluated` event, and the
build corrected it. A stream is named by a conversation or by a run, and a score belongs
to neither. It is written afterwards, possibly again under a new scorer version, by
somebody who must not reopen a finished run's stream. A third scope would change the
storage driver interface for every driver anybody writes. The row carries the documented
payload name for name, so if a score ever does become an event, its shape is settled
([`packages/eval/src/record.ts`](../packages/eval/src/record.ts)).

Nothing writes `judgeRunId` ([#68](https://github.com/rrharvey/whorl/issues/68)), and
nothing reads a case's stored reference outputs
([#63](https://github.com/rrharvey/whorl/issues/63)).

## Deterministic scorers

Pure, versioned, and rerunnable. They cover structural asserts (terminal event type,
required tool called), trajectory metrics (steps, tokens, taint depth), and configuration
checks against the context record. That last kind catches misconfigured experiments,
which are otherwise a silent class of wrong conclusions. No scorer checks the content of
a run's final output ([#69](https://github.com/rrharvey/whorl/issues/69)).

**A scorer that throws writes a row saying so.** Letting the throw out of the projection
would stop the stream, and a stopped reader holds the deletion gate for as long as the
process lives. The row has the shape an unpriced cost figure has, and for the same
reason: a missing score and a zero score must not look the same to an average, so a
distribution leaves errored rows out of its mean and counts them separately.

## Model-graded scorers

The judge runs as a sub-run, its prompt and template versioned like any model call,
metered, failable, and holding its own log. `judgeRunId` on the score row makes every
grade auditable: "why did the judge fail this" is a run to read, never a mystery. Judge
variability is handled the way subject variability is, with trials and distributions.
None of this is built.

## Reading the results

A results query is a query over rows the store already holds. Every score row carries the
case, the variant, the trial index, and the experiment, written by the projection from
the run's own eval block, so distributions needed no new write path and no rescore.

Comparing scores across scorer versions is a category error, and the report tooling makes
it impossible the cheapest way there is: summaries and distributions group by scorer and
version and never produce a merged number. An experiment's results follow the same rule
one level up: a variant's distribution carries the variant's state, and only a variant
that ran everything it planned is a fair thing to put beside another's
([`eval-experiments.md`](./eval-experiments.md)).

## Scoring a replayed run

It works, and two of its numbers do not mean what they mean on a live run. `durationMs`
on a shim-answered call is how long the shim took, never how long the recorded tool took,
so latency and timeout scorers over a replay are measuring the harness. And the
idempotency key on a replayed call is derived from the replay's own run id and step, so
it differs from its source's by construction. Nothing runs, so nothing cares, but a
reader comparing the two logs side by side will notice.

A score row on a replay names the recorded run it came from, so the two are joinable.

## Open issues

- Reading stored reference outputs ([#63](https://github.com/rrharvey/whorl/issues/63))
- LLM judges ([#68](https://github.com/rrharvey/whorl/issues/68))
- Content checks on final output ([#69](https://github.com/rrharvey/whorl/issues/69))
