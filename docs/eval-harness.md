# The evaluation harness

How runs get replayed, scored, and compared.

Not covered here: dashboards and result UI, statistical inference, online evaluation, and
canarying.

## The harness is one reader and one writer of things that already exist

It is not a subsystem.

- A **scorer** is a projection over a durable log, the same kind of thing audit is.
- A **replayed run** is a run, with its own `runId`, log stream, `seq` space, events, and
  barriers. Nothing downstream has to learn a new shape.
- A **fixture** is a recorded `tool.call.completed` payload, read back.
- A **dataset** is a registered durable projection plus its own copies of the content its
  cases need, taken at capture. It registers to receive deletion marks, not to hold blobs in
  place.
- An **LLM judge** is a sub-run with `parentRunId`, exactly as summarization already is:
  metered, evented, failable, provenance-linked.

The log-first topology pays for itself twice here. Isolation is free, because sinks read
specific logs rather than subscribing to a global bus, so production sinks are simply never
pointed at eval streams. And everything the harness reads is already durable for reasons that
had nothing to do with eval.

```
  Recorded event log ────────────┐
        │                        │
   [capture]                 [scorers]  ← mode 0: no execution at all
        │                        │
     Dataset ──► Harness ──► Eval event logs ──► [scorers] ──► Score events
   (copied)      (shim answers              (normal runs)        (eval store)
                  tool calls
                  from fixtures)
```

## Three modes, shipped in order

**Mode 0, observational scoring.** Score recorded runs. No execution, no fixtures, no matching
problem. A scorer is a pure function over a run's durable log emitting `score.evaluated`
events.

This is offline evaluation of production traffic: what fraction of yesterday's runs ended in a
failed tool call, or judge-rate the final answers of this cohort. It ships first because it is
useful alone and every later mode reuses its output path.

**Mode 1, counterfactual replay.** Re-execute a recorded run under a modified configuration.
Model calls are live, because that is the point. Tool calls are answered from fixtures. The
output is a new run whose log can be scored and diffed against the source.

**Mode 2, experiments.** Datasets times variants times trials. Counterfactual replay in bulk,
with declared configuration deltas and repeated trials per case, producing score distributions
per variant.

**Verbatim byte-level replay is deliberately not a mode.** Re-rendering recorded context and
comparing hashes is reconstruction verification, which already exists. A fourth mode
duplicating it would create two owners for one property. The harness invokes reconstruction
where it needs it and does not reimplement it.

**Replay does not require reconstruction.** It requires recorded facts: tool results, messages,
recipes. Tier-1 and tier-2 durability already provide those, so a `snapshot-only` run is fully
replayable and fully scorable.

## Fixtures and the execution shim

In modes 1 and 2 the harness interposes an **execution shim** between the loop and every tool.
The loop does not know it is being replayed: same code path, same events, same barriers. The
shim intercepts each `tool.call.requested`, consults the fixture set, and fulfills the call.

**An effectful tool never executes live under the shim. No exception, no flag, no experiment
override.** The whole value of replay-from-recording is that it is safe to run against
production traffic, and one configuration option that lets a replayed run send an email
destroys that property. Effectful tools resolve from fixtures or the run fails at that step. A
miss policy may simulate an effectful tool's result. It may never perform it.

**Where fixtures come from.** The `tool.call.requested` and `tool.call.completed` pairs on the
source run's log and its sub-runs' logs, plus the blobs their `ContentPart`s reference.
Failures are fixtures too, and replaying a recorded failure is a first-class use: does the new
prompt recover better from this timeout?

Client-fulfilled calls are fixtures like any other. The shim answers immediately, so the
suspension machinery never engages. `run.paused` and `run.resumed` from the source are facts
about the recording, not instructions to the replay.

**Fixture provenance is evented.** Every shim-fulfilled call completes with a normal
`tool.call.completed` on the eval run's log, with `fulfilledBy` kind `system` and a `fixture`
block of `{sourceRunId, sourceToolCallId, matchTier}`. Every answered call is traceable to the
recorded call that answered it, with no side channel.

**Approvals and guardrails split deliberately.** Recorded `approval.*` outcomes replay as
fixtures, because the human decision is an input being held constant. Guardrails run live,
because `guardrail.evaluated` is a pure function of policy version and inputs, and re-running
it under a new policy version is itself a first-class eval.

The dividing line generalizes: **facts from outside the system replay as fixtures, and the
system's own pure functions re-execute.**

## Matching, and divergence as signal

The replayed model will not ask for exactly the recorded calls. Different arguments, different
order, extra calls, missing calls. Sometimes that is noise. Often it is the result: an
experiment testing "does the new prompt make fewer redundant searches" wants divergence and
measures it.

So the matcher never polices divergence. Its job is to answer calls where an answer honestly
exists, and to record what happened where one does not.

For each requested call, in order, first hit wins. Every consumed fixture leaves the candidate
pool, so a fixture answers once.

| Tier         | Rule                                                    | Notes                                                                               |
| ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `exact`      | Same tool, canonicalized-arguments hash equal           | Stable key order, declared-incidental fields stripped                               |
| `identity`   | Same tool, declared `identityFields` equal              | The tool says which arguments are the call — `{path}` for a file read               |
| `matcher`    | Host-supplied matcher accepts a candidate               | Versioned, pure function of the requested call and candidates. No clock, no network |
| `positional` | Same tool, next unconsumed occurrence in recorded order | Brittle but sometimes right. Opted into per tool, never a silent default            |
| —            | Miss                                                    | Falls to the miss policy below                                                      |

A matcher's purity buys eval reproducibility rather than audit integrity, but an eval you
cannot rerun is noise, so the discipline is the same.

`identityFields` and the canonicalization rules live in a tool's **eval spec**, passed next to
the declaration when the tool is registered. Declared, not host-coded, so the framework can
match, report, and diff tools it has never heard of.

The spec is separate from the declaration, and opt-in, on purpose: writing a tool should not
require knowing how replay works. A tool that registers no spec still replays, at the strictest
settings — it matches only when every argument agrees, never by position, and a miss fails. That
is the loud failure rather than the quiet one, which is what makes opting out safe to do by
accident.

**Miss policy**, declared in the tool's eval spec with a per-experiment override. A tool with no
spec fails on a miss:

| Policy     | Status       | Semantics                               | Constraints                                                                                                                |
| ---------- | ------------ | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `fail`     | Ships        | The step fails, evented normally        | The only option for an effectful tool while `simulate` is deferred                                                         |
| `stub`     | Ships        | A declared static result                | For tools whose result rarely matters, like a clock or a feature flag                                                      |
| `simulate` | **Deferred** | An LLM-simulated result, from a sub-run | Metered like all spend. Result tagged `simulated` so scorers can discount it                                               |
| `live`     | **Deferred** | Execute against the world               | Only for tools whose spec claims `safeToReplayLive`, and only when the experiment opts in. Results tagged `live-divergent` |

**Mode 1 ships `fail` and `stub`. The other two rows describe what they will do, not what they
do.** They are in the table because a policy added later must not contradict what the tool spec
already promises, and a row is the cheapest way to hold that ground.

**`simulate` waits on evidence, and the trigger is named.** A simulator needs a prompt contract,
and a prompt contract written before mode 1 has run against recorded traffic is a guess about
which misses happen — which tools have holes in their fixture sets, and whether the hole is a
missing argument, a changed schema, or a tool that simply was not called that way before. The
miss log answers that; nothing else does. Build the simulator when it says so. Deferring costs
nothing, because a new miss policy is additive.

**`live` waits on someone wanting it**, which is a different kind of waiting. Its risk is not
that the design is unproven but that the blast radius is real, so it trails until an experiment
exists that cannot be run any other way.

**Divergence taint.** Once a replayed trajectory has materially departed from its recording,
comparison to that recording weakens. The run stays valid and scorable.

The harness marks the first step where either a fixture resolved below `identity` tier, or the
model's message diverged from the recorded message at the same position by content-hash
inequality. Every later step carries the taint marker.

Scorers decide what to do with it. Trajectory-shape metrics typically ignore it, and
"matches recorded answer" metrics typically stop at it. Taint is reporting, never control
flow. It stops nothing.

**What matching cannot fix.** A recorded multi-turn conversation embeds user turns that
responded to the old assistant output. Replay changes turn _k_, and the recorded user turn
_k+1_ — "yes, do that" — may now point at a different "that". No matcher repairs semantic
incoherence in held-constant user input.

The honest options are to cut cases at exchange boundaries, to replay through with taint doing
the flagging, or to simulate the user. This limitation is fundamental to counterfactual replay
everywhere.

**A case is one exchange.** Cut at the boundary, and let taint flag the cases that were cut
badly. A simulated user is a second model improvising inside the measurement, and an experiment
already runs trials because the first model is stochastic — adding a second source of variance
to the thing being measured makes the distribution harder to read, not the coverage wider.
Multi-turn arrives as a variant kind if the single-exchange suite runs out of things to catch.

## Impurity in replay

The dividing line above, applied to everything impure a run touches, so the next impure thing
added to the framework knows where it goes.

| Source of impurity                 | In a live run                      | In replay                                                                                                                                                                                  |
| ---------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tool execution                     | The world                          | Fixtures via the shim                                                                                                                                                                      |
| Pre-assembly hook (retrieval etc.) | Runs, impure by design             | **Does not run.** Its recorded emissions are already operations on the path, so they replay as data. An experiment may declare `rerunHooks: true`, and re-runs are tagged `live-divergent` |
| Human approvals                    | A human decides                    | Recorded outcome as fixture                                                                                                                                                                |
| Guardrails                         | Evaluated live                     | Re-evaluated live under the experiment's policy version                                                                                                                                    |
| Wall clock                         | `assembledAt`, from the log writer | A new run has a real clock, but where the date enters the prompt comparability dies. Experiments may pin `assembledAt` to the recorded value, declared in the variant and hash-covered     |
| Sampling entropy                   | `rngSeed` recorded                 | `rngSeed` set per trial by the harness, so trials are distinguishable and individually rerunnable                                                                                          |
| Model responses                    | The provider                       | **Live, deliberately.** The one impurity replay exists to expose. Eval runs are therefore nondeterministic, which is why experiments need trials                                           |

The pattern to preserve: facts from outside the system are held constant as fixtures, the
system's own pure functions re-execute, and the thing under test runs live and is the only
thing that does.

## Datasets

**Capture is promotion, because the log forgets.** Log retention is bounded and a regression
suite must not be. So capturing a case copies what it needs out of the operational log into a
dataset store. It does not hold references into a log that will age out beneath it.

A case is:

| Field                                  | Notes                                                                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caseId`, `datasetId`, dataset version | Cases are immutable. Membership changes bump the dataset version, because a score is meaningless without the exact membership it ran over           |
| Initial state                          | The source tree path up to the entry point, plus folded slot state at that viewpoint                                                                |
| Inputs held constant                   | The triggering user messages, recorded approval outcomes, hook-emitted operations                                                                   |
| Fixtures                               | The recorded tool call pairs in scope, plus copied blobs                                                                                            |
| Reference outputs                      | Recorded assistant messages and terminal events, for taint anchoring and matches-recording scorers. Human-authored gold labels optionally alongside |
| Provenance                             | `sourceRunId`, `sourceConversationId`, capture time, capturing principal                                                                            |

**Fixtures copy, they do not pin.** A case takes its own copy of the content it needs when
it is captured, into the dataset's own store. Destroying the source conversation never waits
on a dataset, no lagging registration can hold a deleted user's bytes in place, and the
harness stops needing to reach into storage semantics at all.

**Deletion reaches datasets, and suites rot on purpose.** Copies do not dodge erasure.
Dataset stores register to receive deletion marks, a user-deletion mark propagates to every
case copied from the deleted content, and a case whose asserted basis does not survive that
erasure is tombstoned: metadata and scores survive, the copied content is destroyed, and the
dataset version bumps.

Every case has an asserted basis, because capture refuses without one — see below. So the
question at erasure time is never "was there a basis" but "does this one still hold", which is
a question the recorded assertion can be read against instead of guessed at.

So a regression suite built by sampling production decays as users exercise erasure. That is
correct behavior. Plan for it rather than fight it: keep the stable core of a suite synthetic
or explicitly consented, and treat production-sampled cases as a rotating cohort.

**Sampled capture** reuses the existing escape hatch as its mechanism. Policies like "one in
every N successful runs, every failed run" are a projection with a sampling rule, not a new
pipeline.

**Capturing production content requires the host to assert a retention basis, recorded on the
case.** No assertion, no capture. What counts as a valid basis — consent, synthetic derivation,
a contractual term — is a legal question and stays open; the framework does not answer it and
should not pretend to. What the framework can refuse is to hold a copy of someone's content
that nothing claims a reason to hold. Recording the assertion at capture time means whichever
answer legal gives is a filter over existing rows rather than a rebuild, and a case captured
without one is not a case that has to be re-litigated later — it never existed.

## Experiments

**The recipe fields are the variant axes.** Everything `context.assembled` records for
explainability — model and version, `systemPromptVersion`, `assemblyPolicyId` and its version,
`toolSchemaVersions`, `guardrailPolicyId`, sampling params, `placementPolicy` — is precisely
the space of things an experiment varies.

A **variant** is a declared delta over the baseline configuration in exactly those terms. The
eval run's recipe then records the variant automatically, because the recipe already records
those fields. There is no parallel configuration vocabulary to keep in sync.

An **experiment** is a dataset ID, a dataset version, a baseline config, variants, trials per
case, miss-policy overrides, a clock policy, and a scorer set. It is declared, versioned, and
stored in the eval store.

Each execution is an eval run. `run.started` carries `runKind: eval`, `sourceCaseRef`,
`experimentRef`, `variantId`, and `trialIndex` in its payload.

**Trials, because the subject is stochastic.** Model calls are live, so per-case results are
samples. The harness runs n trials per case per variant, recording a per-trial `rngSeed`, and
reports distributions: pass rates with counts, score spreads across trials, per-case variance.

Significance testing, sequential stopping, and power analysis are deferred. Report the
distribution honestly and let humans read it. Bolted-on inference invites false confidence
faster than it prevents it.

**Cost is metered by construction.** Every eval model call, judge call, and simulated tool
call is a run or sub-run, so spend lands in the existing metering with `experimentRef`
reachable via the run payload. An experiment's cost is a query, not an estimate.

**An experiment declares a spend ceiling or it does not start.** There is no default, because
every number is wrong for somebody and being wrong in this direction is silent — an experiment
is a dataset times variants times trials, and the multiplication is easy to write and hard to
feel. Making the ceiling required means the person who wrote the multiplication is the person
who says what it may cost.

**A variant whose first trials all fail is abandoned rather than run to completion.** A broken
variant is usually broken on trial one, and spending the whole budget confirming it buys
nothing a fail-fast does not.

**`trials` defaults to 1**, so the expensive part of the multiplication is opt-in. Reading a
distribution needs more than one, and a person who wants a distribution knows they want one.

## Scoring

**A scorer is a projection.** It takes one run's durable log, content resolved per the
scorer's declared tag policy, and the case's reference outputs. It emits `score.evaluated`
events carrying
`{ scorerId, scorerVersion, caseRef, experimentRef?, value, passed?, judgeRunId? }`.

Scores are written to the eval store's own log, never to the scored run's log. Scoring happens
later and possibly repeatedly, and must not reopen a completed run's stream.

**Deterministic scorers** are pure, versioned, and rerunnable. They cover structural asserts
such as terminal event type or required tool called, trajectory metrics such as steps and
tokens and taint depth, content checks on the final output, and recipe checks. That last one
catches misconfigured experiments, which are otherwise a silent class of wrong conclusions.

**Model-graded scorers** run the judge as a sub-run, with its prompt and template versioned
like any model call, metered, failable, and holding its own log. `judgeRunId` in the score
event makes every grade auditable to its transcript, so "why did the judge fail this" is a run
to read rather than a mystery. Judge nondeterminism is handled the way subject nondeterminism
is: trials and distributions.

**Re-scoring is append.** A new scorer version emits new `score.evaluated` events and old
scores stand. Reports pin `(scorerId, version)` exactly as reconstruction pins recipe
versions. Comparing scores across scorer versions is a category error the report tooling
should make impossible.

**Mode 0 falls out of this section.** Point the scorer set at recorded production logs instead
of eval runs and scoring is the whole product: no shim, no datasets, no experiments. That is
the argument for building it first.

## Trajectory comparison

The debugger's data model, shared with reports. Given two runs, either recorded against replay
or variant A against variant B on the same case:

- **Step alignment.** Pair steps in order until the first taint. Past it, alignment is
  best-effort by the fixture-match graph, so steps that consumed the same fixtures pair up.
- **Tool-call diff.** Matched calls by the tiers above, unmatched recorded calls where the
  replay skipped work, and unmatched replayed calls where the replay invented work. Matched
  pairs get canonicalized-argument diffs.
- **Recipe diff.** A field-wise diff of `context.assembled` between paired steps. This is
  "what changed in what the model saw", and it is the highest-value debugging view this
  architecture enables. It exists because the recipe is an event.
- **Rendered-payload diff.** Where captures exist, or reconstruction is invoked and succeeds,
  a text diff of actual provider payloads at paired steps. Best-effort by design: "inputs
  unavailable" is a legal outcome, and the diff degrades to recipe level, honestly labeled.

Presentation is deliberately unspecified. This defines the comparison records. Rendering them
is tooling.

## What the harness is not

- **Dashboards and leaderboards.** Projections over `score.evaluated`. Build them after there
  are scores worth looking at.
- **Statistical inference.** Distributions first. Inference when marginal calls are actually
  being made on eval output.
- **Online eval, canarying, and A/B on live traffic.** These touch routing and the inbound
  command surface, with a different risk profile entirely: live users, live effects.
- **Simulated users.** A judge-run variant with a matcher-shaped can of worms, and the reason a
  case is one exchange rather than a conversation. Single-exchange cases plus taint are the
  answer, not the interim one.
- **Prompt optimization loops.** Anything that writes configuration based on scores is an
  agent acting on the framework, not a harness feature. Out of scope on purpose.

The event model already carries what the harness needs, and the taxonomy states it.

## Still to decide

Nothing in this document. One question it touches is somebody else's: what counts as a valid
retention basis for production-sampled content is a legal answer, and the harness is built so
that any of them is a filter rather than a rebuild.
