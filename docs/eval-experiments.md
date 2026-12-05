# Experiments

An experiment runs a dataset times variants times trials and reports score distributions
per variant. A variant is a declared change over a baseline configuration, a different
model, a different prompt version, a different sampling temperature, expressed in exactly
the fields the context record already stores, so there is no parallel configuration
vocabulary to drift out of step with. Trials exist because the model is live and its
output varies run to run, so a per-case result is one sample, and only a distribution is
an answer.

Money is the constraint the design takes most seriously. An experiment declares a spend
ceiling or it does not start. There is no default, because a dataset times variants times
trials is a multiplication that is easy to write and hard to feel, and the person who
wrote it should be the person who says what it may cost. The ceiling is enforced by
reading the metrics projection between runs, which holds the model calls whorl made for
the trials. Before each trial the runner can also ask the host, which counts the spend
whorl cannot see and says whether to go on. An experiment whose spend contains rows the meter could
not price stops as `ceiling-unenforceable`, because a total with unpriced rows in it is
not a bill.

A variant whose first trials all fail is abandoned instead of run to completion, and an
abandoned variant is recorded as abandoned, because a variant that was stopped and a
variant that lost must never read alike.

Cases come from [`eval-datasets.md`](./eval-datasets.md), each trial's replay is
[`eval-replay.md`](./eval-replay.md), and the score rows are
[`eval-scoring.md`](./eval-scoring.md).

## Variants

**The context record's fields are the variant axes**: model, sampling parameters,
`systemPromptVersion`, the assembly policy and its version, `toolSchemaVersions`,
`placementPolicy`, the slot block position, the restatement cadence. A variant is a
delta over the baseline in those terms, so the eval run's own record documents most of
what the variant changed. A variant that moves the slot block leaves a slot that declares
its own `position` where it is, because the declaration is not a variant axis.

Two promises that sentence makes are broken today, named here instead of left to be
found. `guardrailPolicyId` is read by nothing. A guardrail is host code passed with the
run, and `guardrail.evaluated` names it by id and version, so a variant naming the field
is refused at declaration with a message saying so. And five knobs a variant
genuinely can move never reach the record at all: `maxSteps`,
`defaultSuspensionTimeoutMs`, `budgetLimit`, `headroom`, and the miss-policy overrides.
The first two were simply never there. `budgetLimit` and `headroom` are off deliberately,
because they change which nodes survive, and the deviations list already records that
([#39](https://github.com/rrharvey/whorl/issues/39)).

**A delta is a closed record, and what it does not name it does not change.** Every key
is written out, so a variant naming something this build cannot set is a compile error in
TypeScript and a refusal at declaration for configuration read off disk. A declaration is
written by a person and read back after the budget is spent, which is the worst moment to
learn half of it was ignored. A field a variant does state replaces the baseline's whole
value, because half a sampling block is not a sampling block. A partial one would fall
back to the framework's defaults instead of the baseline's numbers, so a variant meaning
to move one number would move three, and the report would credit the wrong one. Miss-policy
overrides are the one exception and layer per tool name, because an override says
something about one tool and nothing about the others.

**Half the axes are values and half are code, and only values fit in a stored row.** A
model name and a temperature are data. The adapter, the renderer, the assembly policy,
the estimator, and the resolver registry are code, so a variant names those by id, and
the host hands the runner a catalog of ids at start. An id the catalog does not hold
refuses the variant before anything runs, because silently keeping the baseline's
renderer under a variant that claims to have swapped it is the exact failure this
prevents.

**A variant changes a turn's per-step shape by naming a function.** A turn can pick each
step's model, sampling, and tool choice with a step settings function. A variant names one
with `stepSettingsId`, and the catalog maps that id to the function, the same way
`rendererId` names a renderer. We chose a function by id over a table of settings keyed by
step number. A turn's shape often depends on what the earlier steps did, such as "answer
with no tools once the search tool has run", and a table keyed by step number cannot say
that. The declaration holds only the name, but nothing is lost from the record. Each step
writes the model, sampling, and tool choice it actually used to its `context.assembled`
event, so two variants with different functions still differ on the record step by step.

One correction the build made: the run summary a scorer reads was missing three fields,
and sampling was the one that mattered. Two variants differing only in temperature came
out looking identically configured, so the configuration-checking scorer would have
passed the one comparison it exists to fail. Sampling, the restatement cadence, and the
hook versions are on the summary now.

## The declaration

An experiment is a dataset id, a dataset version, a baseline, variants, trials per case,
miss-policy overrides, a spend ceiling, a fail-fast threshold, and a scorer set. It is
declared, versioned, and immutable: editing one writes the next version beside it,
because a score is meaningless without the exact configuration it ran under.

There is no clock policy, and the reason is worth stating. The only clock a turn has is
the `now` it is handed, and pinning that would pin every timestamp the log writes, so
every duration in the meter would read zero for the whole experiment. The knob that does
something useful is `includeDate`, an ordinary assembly field that fixes whether the date
reaches the prompt at all. Pinning the assembly date alone:
[#75](https://github.com/rrharvey/whorl/issues/75).

**Three stores, and the split is what makes the ceiling answerable.** A declaration is
derived from no log and written before anything runs, so it goes in a store of its own,
beside the dataset store, registered with no deletion gate. Executions get a third store,
because a declaration is written once while an execution is written when it starts and
again when it stops.

**`experimentRef` on `run.started` names the execution, never the declaration.** The
ceiling's discriminating question is "can a query select exactly the runs one ceiling
governs," and if the ref named the declaration, two runs of it would pool into one total
and the second would start already over budget. The execution row names the declaration
and its version, so pooling two executions is a join anybody can do.
Splitting a pooled ref afterwards is not possible at any price.

Each execution of a case under a variant is an eval run: `run.started` carries
`runKind: eval` and the block saying what the run was an eval of
([`event-types.md`](./event-types.md)). Only the run-sourced shape has a writer
today. A case-driven replay writes it too, naming the case beside the recorded run, so a
reader holding only `run.started` can find the recording without going through the
dataset. The case-only shape has no writer
([#76](https://github.com/rrharvey/whorl/issues/76)).

## Trials and ordering

`trials` defaults to 1, so the expensive part of the multiplication is opt-in: a person
who wants a distribution knows they want one. A trial's coordinates, the experiment, the
variant, the case, and the trial index, are on `run.started`, so trials are
distinguishable with nothing new.

**A trial's seed is deliberately not on the record.** The runner mints one per trial and
keeps it on the trial's own row, and nothing in this build reads it: no assembly policy
samples, no adapter takes a seed. Writing it onto the permanent record would tell every
future reader those runs were seeded and reproducible, and they are not. What a recorded
trial buys is re-execution, running that exact trial again under the same declared
configuration, drawing a fresh sample. Nothing can offer reproduction while the model is
live.

**The runner goes trial-major within a variant**: every case at trial 0, then every case
at trial 1. Two reasons, both load-bearing. A variant's first executions span different
cases, so "the first three failed" is evidence about the variant, never about one bad
case. And no case runs a second time before every case has run once, so an experiment
cut short produced a thin distribution over as much of the dataset as it reached instead
of a complete answer for two cases and nothing for the rest.

The runner does no significance testing or sequential stopping. It reports the
distribution honestly and lets humans read it, because bolted-on inference invites false
confidence faster than it prevents it. Variance and standard deviation stay, because they describe
the sample in front of you and claim nothing about a population.

## The ceiling

**Two units, because neither covers the other.** Tokens are always countable, with no
price sheet at all. Money needs the host's sheet, and a money ceiling read through a
meter that could price nothing would sit at zero forever and never fire, so metered rows
nobody could price stop the experiment as `ceiling-unenforceable`. A currency the meter
does not report in stops it the same way, because nothing here converts.

**It is a soft ceiling with a bounded overshoot, and the bound is stated.** Spend is read
between runs, never during one, and the runner runs one trial at a time, so the most an
experiment can go over is the run already in flight. Aborting that run would leave spend
just as real and a score that is noise, which is worse than one run of overshoot.

**The reading waits for the meter.** Metrics is a projection with a saved position, so a
reading taken the moment a run ends can trail that run, and a lagging reader undercounts,
which means continuing past the ceiling. The runner is the writer, so it knows the
position it wrote: it waits for the meter to have processed through the tail of the run
it just produced before asking what has been spent. A wait that rejects means the meter
stopped, and a ceiling that cannot be read cannot be enforced, which is the same
condition as never having declared one.

**The runner asks the host about spend whorl cannot see.** The metrics projection holds
the model calls whorl made, and nothing else. Host code that runs during a trial, such as
a tool that calls its own model, a slot resolver, or a scorer that calls a paid service,
spends where whorl cannot see. Whorl stores only what the harness observes
([`what-whorl-records.md`](./what-whorl-records.md)), so the runner cannot total that
money itself. The host can, so the runner asks it.

A host passes `spend.beforeTrial` to `runExperiment`. The runner calls it before every
trial with the declaration, the experiment reference, the trial about to run, and the
harness spend so far. Before the first trial there is no harness spend yet, so that field
is absent. The host adds its own records to the harness total and answers
`{ proceed: true }`, or `{ proceed: false, spent }`. The runner writes `spent` into the
execution's stop reason under the code `host-ceiling-reached` and stops the experiment as
`ceiling-reached`. Whorl stores no new number for it. We put the question before each
trial because that is the last moment a stop still saves money. A variant the host stops
before its first trial reads as `not-run`, the same as every variant after it.

A hook that throws stops the experiment as `ceiling-unenforceable`, with the code
`host-spend-unreadable`. A ceiling nobody can read cannot be enforced, the same rule the
meter follows. A host that passes no hook gets a ceiling that counts harness spend only.

**One kind of harness spend the query does not see either.** A summarization inside an
eval run is an ordinary sub-run carrying no eval block, and the `experimentRef` total
does not walk `parentRunId`, so its model call is spend the ceiling never counts. Known
bug: [#55](https://github.com/rrharvey/whorl/issues/55).

**Spend nobody could measure stops the experiment.** A request whose process died is
closed by recovery on the next start, and the meter counts it as `unmetered`
([`metrics.md`](./metrics.md#three-corrections-the-build-made)). The provider may have
billed it in full, so a reading with any unmetered spend makes either kind of ceiling
unenforceable, the same way unpriced spend does for a money ceiling.

## Fail-fast and outcomes

**A variant whose first trials all fail is abandoned.** A broken variant is usually
broken on trial one, and spending the whole budget confirming it buys nothing. The
threshold defaults to three, and the asymmetry with the ceiling's no-default is the
point: being wrong about a ceiling is silent, and being wrong about fail-fast is loud. An
abandoned variant says so on its own row and can be run again.

What counts as a failed trial is the half that matters. A run that failed, a run that
suspended, and a throw on the way into one all count. A fixture miss does not, because a
miss fails the call and never the step, and whether the model recovers is exactly what
the experiment measures. Counting it would abandon the variants the experiment was built
to study. Neither does a failed step inside a run that completed, a scorer that threw, or
a low score. A low score is a variant that lost, which is the measurement.

**An abandoned variant must not be readable as a variant that lost.** The two produce
score rows that look alike, and an abandoned variant is characterized by runs that never
started, for which there is no event, because nothing happened. So the fact cannot be
recovered from the log at any price: the runner writes a state on the execution row or
the fact is gone. Only `completed` means every planned execution ran, and only
`completed` is fair to put beside another variant's numbers. `abandoned`, `refused`,
`ceiling-truncated`, and `not-run` each carry their counts and their reason. One boundary
rule: a variant whose last planned trial took the experiment over its ceiling is
`completed`, because it covered what it set out to cover.

**Fail-fast is per variant across all cases, never per variant per case.** The decision
is whether this variant deserves more budget, which is a fact about the variant. Giving
up per case would hand each variant a different sample size, silently, so variant A's
mean would cover a different case set from variant B's, and the cross-variant comparison
the experiment exists to make would compare incomparable things with nothing saying so.
The same argument settles the case list: a case no variant can run is dropped once,
before the walk, and recorded on the execution, so every variant runs the identical set.

## Open issues

- Variant knobs a check can see ([#39](https://github.com/rrharvey/whorl/issues/39))
- Cost of a wedged meter ([#40](https://github.com/rrharvey/whorl/issues/40))
- Judging each step's model ([#42](https://github.com/rrharvey/whorl/issues/42))
- Experiment totals miss sub-run spend ([#55](https://github.com/rrharvey/whorl/issues/55))
- Pinning the assembly date ([#75](https://github.com/rrharvey/whorl/issues/75))
- Hand-authored eval cases ([#76](https://github.com/rrharvey/whorl/issues/76))
