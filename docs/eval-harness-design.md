# Agent framework — evaluation harness

Status: **draft — first version (2026-08).** Companion to
`observability-and-state-design.md` and `event-taxonomy.md`, same tagging: `[decided]` is
settled, `[proposed]` is a recommendation not yet accepted, `[open]` needs a call. Nothing
in this document is ratified yet; items marked `[decided]` here are _inherited_ — they
restate decisions the other two documents already made, cited so this document cannot
quietly contradict them.

This is the first consumer-side document. The other two specify how runs are recorded;
this one specifies the thing the recording was for: evaluating, testing, and debugging
agents. Per the charter, it is written _before_ the inbound command surface on purpose —
the harness pushes requirements back into the core (§9), and those are cheaper to discover
in a draft than after the log format ships.

Scope: replay modes, fixtures and matching, replay-time impurity, datasets, experiments,
scoring, and trajectory comparison. Not covered: dashboards and result UI (a projection
over score events, deferred), statistical inference (report distributions first), online
evaluation and canarying.

---

## Core premise

**The harness is not a subsystem. It is one reader and one writer of things that already
exist.**

- A **scorer** is a projection over a durable log — the same kind of thing audit is.
- A **replayed run** is a run — its own `runId`, its own log stream, its own `seq` space,
  normal events, normal barriers. Nothing downstream needs to learn a new shape.
- A **fixture** is a recorded `tool.call.completed` payload, read back.
- A **dataset** is a registered durable projection plus pinned blobs — subject to the same
  two-phase deletion gate as audit (design doc, tension 1).
- An **LLM judge** is a sub-run with `parentRunId`, exactly as summarization already is
  (design doc §3): metered, evented, failable, provenance-linked.

The log-first topology pays for itself here twice. First, isolation is free: sinks are
readers of _specific_ logs, not subscribers to a global bus, so eval runs cannot pollute
production projections — production sinks are simply never pointed at eval streams. No
filtering flag, no envelope change, no quarantine logic. Second, everything the harness
needs to read — tool results, context recipes, message content — is already durable at
tier-1/tier-2, for reasons that had nothing to do with eval. The harness inherits its
inputs.

```
  Recorded event log ────────────┐
        │                        │
   [capture]                 [scorers]  ← mode 0: no execution at all
        │                        │
     Dataset ──► Harness ──► Eval event logs ──► [scorers] ──► Score events
   (pinned)      (shim answers              (normal runs)        (eval store)
                  tool calls
                  from fixtures)
```

---

## 1. Three modes, shipped in order `[proposed]`

**Mode 0 — observational scoring.** Score recorded runs. No execution, no fixtures, no
matching problem. A scorer is a pure function over a run's durable log (plus resolved
content per its declared tag policy) emitting `score.evaluated` events. This is offline
evaluation of production traffic — "what fraction of yesterday's runs ended in a failed
tool call," "judge-rate the final answers of this cohort" — and it exercises the scoring
machinery (§7) with none of the replay machinery. It should ship first because it is
useful alone and because every later mode reuses its output path.

**Mode 1 — counterfactual replay.** Re-execute a recorded run under a modified
configuration. Model calls are **live** — that is the point; the question is what the new
model, prompt, or policy does. Tool calls are **answered from fixtures** (§2). The output
is a new run whose log can be scored (mode 0 machinery) and diffed against the source
(§8).

**Mode 2 — experiments.** Datasets × variants × trials: counterfactual replay in bulk,
with declared configuration deltas and repeated trials per case, producing score
distributions per variant (§6).

Verbatim byte-level replay is deliberately **not** a mode. Re-rendering recorded context
and comparing hashes already exists — it is reconstruction verification (design doc §5) —
and adding a fourth mode that duplicates it would create two owners for one property.
The harness _invokes_ reconstruction where it needs it (e.g., diffing rendered payloads,
§8); it does not reimplement it.

**Relationship to the reconstruction demotion.** The charter demotes bit-exact
reconstruction from launch guarantee to sampled integrity check; nothing in this document
reverses that. Counterfactual replay does not require reconstruction — it requires
recorded _facts_ (tool results, messages, recipes), which tier-1/tier-2 durability
already provides. A `snapshot-only` run is fully replayable and fully scorable. This is
worth a sentence because it would be easy to assume the harness is the reconstruction
machinery's customer; it is not. Its customer remains audit, if that customer ever
arrives.

---

## 2. Fixtures and the execution shim `[proposed]`

In modes 1 and 2 the harness interposes an **execution shim** between the loop and every
tool. The loop does not know it is being replayed — same code path, same events, same
barriers. The shim intercepts each `tool.call.requested`, consults the fixture set, and
fulfills the call.

**The hard rule, stated first: an effectful tool never executes live under the shim. No
exception, no flag, no experiment override.** `[proposed→should be ratified early]` The
entire value of replay-from-recording is that it is safe to run against production
traffic; one configuration option that lets a replayed run send an email destroys that
property categorically. Tools declared effectful (taxonomy §5) resolve from fixtures or
the run fails at that step. A miss policy (§3) may _simulate_ an effectful tool's result;
it may never _perform_ it.

**Fixture source.** The fixtures for a case are the `tool.call.requested` /
`tool.call.completed` (or `.failed` — failures are fixtures too, and replaying recorded
failures is a first-class use: "does the new prompt recover better from this timeout")
pairs on the source run's log and its sub-runs' logs, plus the blobs their `ContentPart`s
reference. Client-fulfilled calls are fixtures like any other — in replay the shim
answers immediately, so the suspension machinery never engages. `run.paused` /
`run.resumed` from the source are facts about the recording, not instructions to the
replay.

**Fixture provenance is evented.** Every shim-fulfilled call completes with a normal
`tool.call.completed` on the eval run's log, with `fulfilledBy` kind `system` and a
payload block: `fixture: { sourceRunId, sourceToolCallId, matchTier }`. Every answered
call in an eval run is therefore traceable to the recorded call that answered it, and the
match tier (§3) that connected them, without any side channel. Scorers and the diff tool
read divergence out of the log like everything else.

**Approvals and guardrails split, deliberately.** Recorded `approval.*` outcomes replay
as fixtures — the human decision is an input being held constant. Guardrails run **live**
— `guardrail.evaluated` is a pure function of policy version and inputs, and re-running
it under a _new_ policy version is itself a first-class eval: regression-test a guardrail
change against a month of recorded traffic before shipping it. The dividing line
generalizes: **facts from outside the system replay as fixtures; the system's own pure
functions re-execute.** That line is the whole design of §4.

---

## 3. Matching, and divergence as signal `[proposed]`

The central hard problem. The replayed model will not ask for exactly the recorded calls
— different arguments, different order, extra calls, missing calls. Sometimes that is
noise; often **it is the result**. An experiment testing "does the new prompt make fewer
redundant searches" _wants_ divergence and measures it. So the matcher's job is never to
police divergence — it is to answer calls where an answer honestly exists, and to record
what happened where one doesn't.

**The pipeline.** For each requested call, in order, first hit wins; every consumed
fixture is removed from the candidate pool (a fixture answers once):

| Tier         | Rule                                                    | Notes                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exact`      | Same tool, canonicalized-arguments hash equal           | Canonicalization: stable key order, declared-incidental fields stripped (below)                                                                                                                                                     |
| `identity`   | Same tool, declared `identityFields` equal              | The tool says which arguments _are_ the call — `{path}` for a file read; `{query}` matters, `{page_size}` doesn't                                                                                                                   |
| `matcher`    | Host-supplied matcher accepts a candidate               | Versioned, pure function of `(requested call, candidate fixtures)` — no clock, no network. Purity here buys eval _reproducibility_ rather than audit integrity, but an eval you can't rerun is noise, so the discipline is the same |
| `positional` | Same tool, next unconsumed occurrence in recorded order | Honest brittleness, sometimes right (idempotent reads in a loop) — must be opted into per tool, never a silent default                                                                                                              |
| —            | Miss → miss policy                                      | Below                                                                                                                                                                                                                               |

`identityFields` and canonicalization rules live on the **tool declaration**, alongside
`effectful` and `honorsIdempotencyKey` — declared, not host-coded, for the same reason as
slot declarations: the framework can then match, report, and diff tools it has never
heard of. This is a core-contract change and appears in §9.

**Miss policy**, declared per tool with per-experiment override:

| Policy     | Semantics                                      | Constraints                                                                                                                                                                                                                                          |
| ---------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fail`     | The step fails, evented normally               | **Default for effectful tools, and their only options are `fail` and `simulate`**                                                                                                                                                                    |
| `stub`     | A declared static result                       | For tools whose result rarely matters (clock, feature flags)                                                                                                                                                                                         |
| `simulate` | An LLM-simulated result, produced by a sub-run | Judge-style run, `parentRunId` set, metered like all spend; result tagged `simulated` so scorers can discount or exclude trajectories that ran on fiction                                                                                            |
| `live`     | Execute against the world                      | Only for tools declared `safeToReplayLive` (read-only against a tolerably drifting source, e.g. a search index) **and** the experiment opts in. Results tagged `live-divergent` — the input is no longer held constant, and comparisons must know it |

**Divergence taint.** `[proposed]` Once a replayed trajectory has materially departed
from its recording, downstream comparison to the recording weakens — but the run remains
valid and scorable. Rule: the harness marks the first step at which either (a) a fixture
resolved below `identity` tier, or (b) the model's message diverged from the recorded
message at the same position (content-hash inequality — crude and honest; anything
smarter is a scorer's job). Every subsequent step carries the taint marker. Scorers
choose what to do with it; typical: trajectory-shape metrics ignore it, "matches recorded
answer" metrics stop at it. Taint is reporting, never control flow — it stops nothing.

**What matching cannot fix, stated honestly.** A recorded _multi-turn_ conversation
embeds user turns that responded to the _old_ assistant output. Replay changes turn _k_;
the recorded user turn _k+1_ — "yes, do that" — may now point at a different "that."
No matcher repairs semantic incoherence in held-constant user input. The honest options:
cut cases at exchange boundaries (most cases become single-exchange, which is where most
eval value lives anyway); replay through with taint doing the flagging; or simulate the
user, which is a judge-run variant and remains `[open]` (question 18). The harness
provides the mechanisms; case authors choose cut points. This limitation is fundamental
to counterfactual replay everywhere, not a defect of this design — but a design that
doesn't say it out loud will be blamed for it.

---

## 4. Impurity in replay, generalized `[proposed]`

§2's dividing line, applied to everything impure a run touches. One table, so the next
impure thing added to the framework knows where it goes:

| Source of impurity                 | In a live run                      | In replay                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool execution                     | The world                          | Fixtures via the shim (§2–3)                                                                                                                                                                                                                                                                                                            |
| Pre-assembly hook (retrieval etc.) | Runs, impure by design             | **Does not run.** Its recorded emissions are operations already on the path — they replay as data, for free, because the proposal phase captured them as operations (design doc §5). An experiment may declare `rerunHooks: true` for exactly the hook-under-test case; hook re-runs are tagged `live-divergent` like `live` tool calls |
| Human approvals                    | A human decides                    | Recorded outcome as fixture (§2)                                                                                                                                                                                                                                                                                                        |
| Guardrails                         | Evaluated live                     | Re-evaluated live under the experiment's policy version (§2)                                                                                                                                                                                                                                                                            |
| Wall clock                         | `assembledAt`, from the log writer | The eval run is a new run with a real clock — but where the date enters the prompt, comparability dies. Experiments may declare a **clock override**: `assembledAt` pinned to the recorded value, declared in the variant, recorded in the recipe, hash-covered like every other assembly input                                         |
| Sampling entropy                   | `rngSeed` recorded                 | `rngSeed` set per trial by the harness, recorded — trials are distinguishable and individually rerunnable                                                                                                                                                                                                                               |
| Model responses                    | The provider                       | **Live — deliberately.** The one impurity replay exists to expose. Consequence: eval runs are nondeterministic, so experiments need _trials_, and results are distributions (§6)                                                                                                                                                        |

The pattern to preserve when extending: _facts from outside the system are held constant
as fixtures; the system's own pure functions re-execute; the thing under test runs live
and is the only thing that does._ A future contributor adding, say, an embedding-lookup
step should be able to classify it from this table without a meeting.

---

## 5. Datasets `[proposed]`

**Capture is promotion, because the log forgets.** Log retention is bounded (design doc,
core premise); a regression suite must not be. Capturing a case therefore _copies_ what
it needs out of the operational log into a **dataset store** — it does not hold
references into a log that will age out beneath it.

**A case is:**

| Field                                  | Notes                                                                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caseId`, `datasetId`, dataset version | Cases immutable; membership changes bump the dataset version — a score is meaningless without the exact membership it ran over                           |
| Initial state                          | The source tree path up to the case's entry point, plus folded slot state at that viewpoint — i.e. everything `state(node, viewpoint)` needs, copied     |
| Inputs held constant                   | The triggering user message(s); recorded approval outcomes; hook-emitted operations                                                                      |
| Fixtures                               | The recorded tool call pairs in scope, plus pinned blobs                                                                                                 |
| Reference outputs                      | The recorded assistant messages and terminal events — for taint anchoring and matches-recording scorers; optionally human-authored gold labels alongside |
| Provenance                             | `sourceRunId`, `sourceConversationId`, capture time, capturing principal                                                                                 |

**Blobs pin, and GC must know.** A dataset holds `ContentPart` refs whose blobs the
existing GC rule would collect once the source events age out or delete. Amendment to the
GC rule (§9): registered dataset stores are blob **reference holders** — a blob referenced
by a live dataset case is live. This is the one place the harness reaches into storage
semantics rather than riding existing ones, so it is called out loudly.

**Deletion reaches datasets, and suites rot. On purpose.** Dataset stores register as
durable projections in the two-phase deletion gate (design doc, tension 1) — a
user-deletion mark propagates, and a case whose source content is erased without an
independent retention basis (host policy: consent, contract, synthetic origin) is
**tombstoned**: metadata and scores survive, content is gone, the dataset version bumps.
Consequence stated so nobody is surprised in a year: a regression suite built by sampling
production will decay as users exercise erasure. That is correct behavior, not a bug. The
mitigation is planned, not fought: keep the stable core of a suite synthetic or
explicitly consented, and treat production-sampled cases as a rotating cohort.

**Sampled capture.** Continuous capture policies — "one in every N successful runs, every
failed run" — reuse the sampled-capture escape hatch (taxonomy §4) as their mechanism.
Production traffic becoming regression data is a projection with a sampling rule, not a
new pipeline.

---

## 6. Experiments `[proposed]`

**The recipe fields are the variant axes.** This is the design's nicest closure, and it
was free: everything `context.assembled` records for explainability — model and version,
`systemPromptVersion`, `assemblyPolicyId`+version, `toolSchemaVersions`,
`guardrailPolicyId`, sampling params, `placementPolicy` — is precisely the space of
things an experiment varies. A **variant** is a declared delta over the baseline
configuration in exactly those terms; the eval run's recipe then _records_ the variant by
construction, because the recipe already records those fields. No parallel configuration
vocabulary; nothing to keep in sync.

**An experiment is** `(datasetId, dataset version, baseline config, variants[], trials
per case, miss-policy overrides, clock policy, scorer set)` — declared, versioned, stored
in the eval store. Each execution is an eval run: `run.started` carries
`runKind: eval`, `sourceCaseRef`, `experimentRef`, `variantId`, `trialIndex` in its
payload (payload, not envelope — the envelope is forever, and this is one consumer's
concern; §9).

**Trials, because the subject is stochastic.** Model calls are live, so per-case results
are samples. The harness runs _n_ trials per case per variant (per-trial `rngSeed`
recorded), and reports **distributions** — pass rates with counts, score spreads across
trials, per-case variance. Deliberately deferred: significance testing, sequential
stopping, power analysis. Report the distribution honestly and let humans read it; bolted-on
inference invites false confidence faster than it prevents it. Revisit when someone is
making ship/no-ship calls on marginal deltas (`[open]`, question 20 covers the cost side).

**Cost is metered by construction.** Every eval model call, judge call, and simulated
tool call is a run or sub-run — spend lands in the existing metering with `experimentRef`
reachable via the run payload. An experiment's cost is a query, not an estimate. Budget
_enforcement_ (cap an experiment, fail fast when a variant is pathologically chatty) is
`[open]` — question 20.

---

## 7. Scoring `[proposed]`

**A scorer is a projection.** Input: one eval (or recorded) run's durable log, content
resolved per the scorer's declared tag policy, plus the case's reference outputs.
Output: `score.evaluated` events — entity `score`, verb from the closed set, the
`guardrail.evaluated` pattern: point-in-time check, outcome in the payload
(`{ scorerId, scorerVersion, caseRef, experimentRef?, value, passed?, judgeRunId? }`).
Written to the eval store's own log, not to the scored run's log — scoring happens later,
possibly repeatedly, and must not reopen a completed run's stream.

**Two scorer kinds, one output shape:**

- **Deterministic scorers** — pure functions, versioned, rerunnable: structural asserts
  (terminal event type, required tool called, forbidden tool absent), trajectory metrics
  (steps, tool calls, tokens, wall time from `ts` deltas, divergence-taint depth),
  content checks (regex/schema on final output), recipe checks (was the expected template
  version actually in effect — catches misconfigured experiments, which are otherwise a
  silent class of wrong conclusions).
- **Model-graded scorers** — the judge is a sub-run: `parentRunId` set, prompt and
  template versioned like any model call, metered, failable, its own log. `judgeRunId`
  in the score event makes every grade auditable to its transcript — "why did the judge
  fail this" is a run to read, not a mystery. Judge nondeterminism is handled the same
  way subject nondeterminism is: trials and distributions, not pretended away.

**Re-scoring is append.** New scorer version, new `score.evaluated` events; old scores
stand. Reports pin `(scorerId, version)` exactly as reconstruction pins recipe versions —
comparing scores across scorer versions is a category error the report tooling should
make impossible rather than merely discourage.

**Mode 0 falls out.** Point the scorer set at recorded production logs instead of eval
runs and this section is the whole product — no shim, no datasets, no experiments.
Which is the argument for building §7 first.

---

## 8. Trajectory comparison `[proposed]`

The debugger's data model, shared with reports. Given two runs (recorded vs replay, or
variant A vs variant B on the same case):

- **Step alignment** — pair steps in order until first taint; past it, alignment is
  best-effort by the fixture-match graph (steps that consumed the same fixtures pair up).
- **Tool-call diff** — matched calls (by the §3 tiers, reused — one matcher, two
  consumers), unmatched recorded calls (the replay skipped work), unmatched replayed
  calls (the replay invented work). For matched pairs, canonicalized-argument diffs.
- **Recipe diff** — field-wise diff of `context.assembled` between paired steps. This is
  "what changed in what the model saw," and it is the single highest-value debugging
  view this architecture enables — it exists _because_ the recipe is an event, and would
  be impossible if assembly inputs weren't recorded.
- **Rendered-payload diff** — where captures exist (or reconstruction is invoked and
  succeeds), a text diff of actual provider payloads at paired steps. Best-effort by
  design: `inputs unavailable` is a legal outcome (taxonomy §4) and the diff degrades to
  recipe level, honestly labeled.

Deliberately not specified here: presentation. This section defines the comparison
_records_; rendering them is tooling, and freezing UI into a design doc is how docs rot.

---

## 9. Requirements pushed back into the core

The stated purpose of writing this document early. Changes the harness needs from the
other two documents, in rough order of how much they'd hurt to retrofit:

1. **Tool contract: matching metadata.** `identityFields`, canonicalization rules,
   `safeToReplayLive`, default miss policy, optional `simulate` prompt hints — alongside
   `effectful` and `honorsIdempotencyKey` in the tool declaration. Hurts most to
   retrofit: tool declarations are host-authored surface, and every tool written before
   the fields exist matches at `positional`-or-worse forever until edited.
2. **Blob GC: dataset stores are reference holders.** The GC rule gains "…or referenced
   by a registered dataset store." Without it, the first aged-out source run silently
   breaks a regression suite's fixtures — discovered at replay time, weeks later.
3. **Two-phase deletion registry: dataset stores register.** Tension 1's checkpoint
   gate covers them; erasure tombstones cases (§5).
4. **`run.started` payload: `runKind` + eval provenance block** (`sourceCaseRef`,
   `experimentRef`, `variantId`, `trialIndex`). Payload-level and must-ignore-safe —
   cheap now, awkward to bolt on after consumers assume every run is production.
5. **`fulfilledBy` fixture convention.** The payload block in §2 (`fixture:
{sourceRunId, sourceToolCallId, matchTier}`) becomes a documented convention in the
   taxonomy, so generic consumers can render replayed runs without harness-specific
   knowledge.
6. **Recipe: declared clock override.** `assembledAt` may be pinned by declared
   experiment policy (§4) — one sentence in the taxonomy's `assembledAt` row, hash-
   covered like everything else.
7. **Operations record their emitter.** Appendix A already adds `proposalHookVersions[]` for
   explainability; the harness needs the per-operation link (which hook emitted this) so
   `rerunHooks` experiments know which recorded operations to suppress. Same amendment,
   slightly stronger.
8. **`score.evaluated` joins the type list** — one row, closed verb set intact.
9. **Confirmation, not change:** stream-scoped drivers and log-first fan-out already
   give eval isolation for free (§ Core premise). Recorded here so nobody adds an
   eval-quarantine mechanism that duplicates what topology already provides.

---

## 10. What the harness is not

Deferred, with reasons rather than hand-waving:

- **Dashboards and leaderboards** — projections over `score.evaluated`; build after
  there are scores worth looking at.
- **Statistical inference** — distributions first (§6); inference when marginal calls
  are actually being made on eval output.
- **Online eval / canarying / A-B on live traffic** — touches routing and the inbound
  command surface; different risk profile entirely (live users, live effects). After
  question 8's document, if at all.
- **Simulated users** — a judge-run variant with a matcher-shaped can of worms;
  `[open]` question 18 rather than a section, because single-exchange cases plus taint
  cover the near-term need.
- **Prompt optimization loops** — anything that _writes_ configuration based on scores
  is an agent acting on the framework, not a harness feature. Out of scope on purpose.

---

## Open questions

Numbering continues across all three documents.

| #   | Question                                                                                                                                                                  | Status                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 17  | Simulated tool results — prompt contract, cost caps, and how loudly `simulated`-tagged trajectories are discounted by default scorers                                     | Open — blocks nothing in modes 0–1 with `fail` defaults; blocks comfortable mode-2 ergonomics        |
| 18  | Multi-turn counterfactuals — simulated user as a judge-run variant, or single-exchange cases as the durable answer                                                        | Open — taint (§3) is the honest interim                                                              |
| 19  | Dataset retention bases — what host policy must assert for a production-sampled case to survive source erasure (consent capture, synthetic derivation, contractual basis) | Open — legal input needed; tombstoning (§5) is safe-by-default meanwhile                             |
| 20  | Experiment cost governance — budget caps, fail-fast on pathological variants, trial-count defaults                                                                        | Open — pure tuning until the first surprising bill, which is exactly when it stops being pure tuning |

---

## Appendix — amendments this document implies in its companions

To fold in, so the three artifacts cannot silently diverge (the taxonomy owes items 1, 4,
5, 6, 8 of §9; the design doc owes 2, 3, 7; item 9 is confirmatory).

## Sequencing note

Build order falls out of the mode order: §7 scorers against recorded logs (mode 0, no new
machinery beyond the eval store), then the shim with `fail`-only miss policy and
`exact`/`identity` matching (a usable mode 1 without matchers, stubs, or simulation),
then datasets-as-capture, then experiments. Each stage is useful shipped alone. The
matcher tiers below `identity`, simulation, and `live` replay are all additive under
must-ignore and can trail by months without blocking anything — which is the property the
whole event model was designed to have, exercised by its first real consumer.
