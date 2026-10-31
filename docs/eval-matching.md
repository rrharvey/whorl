# Matching recorded calls

During a replay, a shim answers every tool call the model makes from the calls the
original run recorded. This page covers how the shim picks a recording for a call, what
it does when no recording fits, and how the harness marks the point where a replay
stopped following its recording.

Matching tries two tiers in order, and the first hit wins. `exact` needs the same tool
and the same arguments once they are put in a standard form. `identity` needs the same
tool and the same values for the arguments the tool says identify the call. A tool says which arguments matter in
its eval spec, which is optional.

A call that matches nothing falls to the tool's miss policy. `fail` fails the call the
way a live failure would, and the run carries on, so the model gets the same chance to
recover it would have had from a timeout. `stub` answers with a fixed result the spec
declared. A stub is never given to a tool that changes the world.

A replay that departs from its recording stays valid. The
harness marks the first step that departed, and every step after it, and calls the mark
taint. Taint is worked out afterwards by comparing the two logs. It is never an event and
never a field, because a run would have to know it was a replay to mark itself.

The shim, fixtures, and the rest of replay are on [`eval-replay.md`](./eval-replay.md).

## Matching

For each requested call, in order, first hit wins, and every consumed fixture leaves the
pool, so a fixture answers once.

| Tier       | Status | Rule                                                                                                                     |
| ---------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `exact`    | Built  | Same tool, normalized-arguments hash equal (stable key order, declared-incidental fields stripped)                       |
| `identity` | Built  | Same tool, declared `identityFields` equal — the tool says which arguments _are_ the call, like `{path}` for a file read |
| —          | Miss   | Nothing above answered; falls to the miss policy                                                                         |

The replay tries these tiers and nothing else. A tool that opts into `matcher` or
`positional` still misses, and the failure says the tier is not built
([#64](https://github.com/rrharvey/whorl/issues/64),
[#65](https://github.com/rrharvey/whorl/issues/65)).

The identity tier declines any call that supplied none of its identity fields, which
covers more than a tool that declared none. Both cases key to the empty object, and an
empty object equals every other empty object, so matching on it would answer every call
to that tool with the first recording whatever the arguments were. A misspelled field
name, a nested one, and a genuinely optional one all land there, and all three would
have read clean. Declining costs a miss, and a miss is loud.

`identityFields` and the normalization rules live in a tool's **eval spec**, registered
beside the declaration, so the framework can match, report, and diff tools it has never
heard of. The spec is opt-in on purpose: writing a tool should not require knowing how
replay works, and a tool with no spec still replays at the strictest settings, matching
only when every argument agrees, with a miss failing. A replay may also pass specs of its
own, and those win over the registered ones. The registry itself never reaches the shim,
only the specs do, which keeps "nothing the shim holds could run a tool" true by
construction.

## Miss policy

Declared in the tool's eval spec, with a per-experiment override. A tool with no spec
fails on a miss.

| Policy | Status | Semantics                                                                                |
| ------ | ------ | ---------------------------------------------------------------------------------------- |
| `fail` | Built  | The call fails, evented normally. The only option for an effectful tool                  |
| `stub` | Built  | The static result the spec declared. For tools whose result rarely matters, like a clock |

A spec asking for `simulate` or `live` gets a failed call saying the policy is not built
([#66](https://github.com/rrharvey/whorl/issues/66),
[#67](https://github.com/rrharvey/whorl/issues/67)). Quietly falling back to `fail` would
contradict the declaration.

**`fail` fails the call, never the step.** `tool.call.failed` is written, the model is
handed an error node the way it is for a tool that threw, and the run carries on. That is
the same shape a live failure has, which is the point: the model gets to recover from a
missing fixture exactly as it would from a timeout, and whether it does is worth
measuring. Four codes say which rule was hit: `fixture-miss`, `stub-refused` (the spec
says `stub` and the run's own declaration says the tool changes the world),
`stub-not-declared`, and `miss-policy-not-built`.

**A `stub` spec carries the result it stubs with, and the type makes the pair
inseparable.** The policy and its result are one union, so a spec naming `stub` with
nothing to answer does not compile, and an effectful spec cannot carry a result at all.
The declaration parser checks the same rules for a spec arriving as data, because a typo
in local config should be a startup error. Even so, a stub is refused at answer time for
an effectful tool, because a tool that was read-only when its spec was written can be
effectful in the run being replayed, and the run's own declaration wins. Answering "it
worked" for something that moves money is the one answer worse than failing.

**`simulate` waits on evidence.** A simulator needs a prompt contract, and writing one
before replay has run against recorded traffic is a guess about which misses actually
happen. Every miss is already durable as a `tool.call.failed` with one of the four
codes. The reader that gathers them into "which tools miss, and why" comes before the
simulator. **`live` waits on someone wanting it**: its blast radius is real, so it
trails until an experiment exists that cannot run any other way.

## Divergence is marked, never policed

Once a replay has materially departed from its recording, comparison to that recording
weakens. The run stays valid and scorable. The harness marks the first departed step and
every step after it, and the docs call that mark **taint**. Three things count as
departing:

- A call the shim answered without a recording that matched well: a stand-in, a miss, or
  a match at any tier besides `exact` and `identity`. An answer with no recorded call
  behind it is the strongest kind of departure, never an absent one.
- The model's message differing from the recorded message at the same step, compared by
  the hashes the content parts already carry. The parts and never the tool calls: an
  unrecorded call taints under the first rule, and a call matched at `identity` is one
  the tool itself says is the same call.
- The framework refusing a call here that it did not refuse there, or refusing a
  different one. This rule exists because a refused call reaches nothing else: without
  it, "replay this run with that tool taken away" reported the denying step clean, and
  taint arrived one step late.

**Taint is derived from the two logs after the fact, never an event and never a field.**
A run would have to know it was replaying to mark its own steps, which "the loop does
not know" forbids, and computing it afterwards makes "taint is reporting, never control
flow" true by construction. The comparison carries its own version, already at 2 since
refused calls started counting, because a change to what counts as departing changes
every number computed from it. No scorer reads taint
([#70](https://github.com/rrharvey/whorl/issues/70)).

**What matching cannot fix.** A recorded multi-turn conversation embeds user turns that
responded to the old assistant output. Replay changes turn _k_, and the recorded user
turn _k+1_, "yes, do that," may now point at a different "that." No matcher repairs that,
and the limitation is fundamental to what-if replay everywhere. So a case is one
exchange, cut at the boundary, with taint flagging the cases that were cut badly. A
simulated user would add a second source of variance inside the measurement, and
experiments already run trials because the first model's output varies.

## Open issues

- `matcher` tier ([#64](https://github.com/rrharvey/whorl/issues/64))
- `positional` tier ([#65](https://github.com/rrharvey/whorl/issues/65))
- `simulate` miss policy ([#66](https://github.com/rrharvey/whorl/issues/66))
- `live` miss policy ([#67](https://github.com/rrharvey/whorl/issues/67))
- Taint-aware scoring ([#70](https://github.com/rrharvey/whorl/issues/70))
