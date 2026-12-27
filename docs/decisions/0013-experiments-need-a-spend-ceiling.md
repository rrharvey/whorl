# 0013. Experiments need a spend ceiling, read between trials

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-experiments.md`.

## Context

An experiment multiplies cases by variants by trials, and every trial calls a live
model. The multiplication is easy to write and hard to feel. A wrong guess costs real
money.

## Decision

An experiment declares a ceiling in tokens or money, or it does not start. There is no
default. The runner reads spend from the metrics projection between trials, after the
projection has caught up with the trial just written. It also asks the host before each
trial, through `spend.beforeTrial`, about spend Whorl cannot see. Spend the meter cannot
price, or cannot measure at all, stops the experiment as `ceiling-unenforceable`.

## Consequences

- The person who writes the multiplication says what it may cost.
- The ceiling is soft. The most an experiment can overshoot is the trial in flight.
- A meter that stops or falls behind stops the experiment, because a ceiling nobody can
  read cannot be enforced.
- The spend reading includes the sub-runs the projection has recorded under each trial,
  such as a summarization.

## Options rejected

- **A default ceiling.** It would make the cost nobody's decision.
- **Aborting the trial in flight at the ceiling.** The spend would be just as real, and
  the score would be noise.
- **Reading spend before the meter catches up.** A lagging reading undercounts and lets
  the experiment run past its ceiling.
