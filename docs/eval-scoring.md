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

A plain scorer reads structure, trajectory, and the context record, and no content: no
message text, no tool arguments, no system prompt. That is the same rule the metrics
projection follows, and it is why a plain scorer needs no tag policy and no blob reads. A
scorer that has to judge what a tool decided declares the tools it reads and the content
tags it may read them under, and the fold hands it those arguments and results. Its
verdict lands as a row like any other, and the content stays out of the row. Model-graded
scoring is not built ([#68](https://github.com/rrharvey/whorl/issues/68)).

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

## Scorers that read tool content

A tool can decide what a run did, and then the claim worth checking sits in the tool's
arguments or its result. A weather agent's `get_forecast` tool picks the station and
returns the numbers, and the model only phrases them. A `ToolContentScorer` reads those:

```ts
const aboveFreezing: ToolContentScorer = {
  id: 'weather/forecast-above-freezing',
  version: 1,
  toolContent: { tools: ['get_forecast'], revealTags: ['tool-io'] },
  score(run, toolCalls) {
    const result = toolCalls[0]?.result
    if (result?.state !== 'revealed') return undefined
    const { high } = JSON.parse(result.text) as { high: number }
    return { value: high, passed: high > 0 }
  },
}
```

**The scorer names its tools, and sees no others.** The fold holds content only for tools
some scorer declared, and each scorer's list is filtered to its own declaration. The
scorer gets one entry per call, in request order, with the `toolCallId` that joins it to
the summary's `toolCalls`. A call the run requested and never closed comes through as
`unfinished`, because its arguments are still what the model asked for. The summary leaves
that call out, and it stays free of content for every scorer.

**The scorer declares its tag policy, and the policy has no default.** What a scorer may
read is the host's decision, and a default would make it nobody's. A part is revealed when
at least one of its tags is in `revealTags`, the rule the client stream uses. Untagged
content comes out `withheld`, and so does any tag the list leaves out. A dropped secret is
`withheld` whatever the list says, because no value was ever written. The framework stamps
`tool-io` on tool arguments and results, so `['tool-io']` reads them unless a host tagged
them differently. A withheld part keeps its size, hash, media type and tags.

**The fold resolves blobs at the run's end, and the scorer stays pure.** `score` is still
synchronous. The fold reads any blob a policy reveals when the terminal event arrives, then
calls the scorers with text in hand. The projection folds one event at a time on a stream,
so that wait keeps the stream in order. A set of scorers that declares no tools never waits
and never reads a blob. A blob that cannot be read arrives as `unavailable`, with the reason
`missing` or `unreadable`. A storage failure lands there too, because a throw would stop
the reader and hold the deletion gate. Bytes that are not UTF-8 text are `unreadable`. The
scorer decides what that means for its claim: return `undefined` to write no row, or throw
to write a row saying it could not score.

**A throw keeps its type and loses its message.** A plain scorer's failed row carries the
error's message. A scorer that reads content gets the error's type only, because a message
can quote the content. `JSON.parse` does exactly that, and a score row must hold a verdict
and never the content behind it.

**The version covers the declaration.** Changing the tools or the tags can change the
number, so it moves the scorer's version like any other change to what it computes. Scoring
past runs under the new version takes a new reader name, as it does for any scorer. A
scorer over a replayed run reads what the replay answered, which can be a stub. The
summary's `matchTier` says which calls came from a recording.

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
