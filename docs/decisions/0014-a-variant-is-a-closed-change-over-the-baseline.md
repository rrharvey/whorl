# 0014. A variant is a closed change over the baseline

**Status:** accepted. Recorded on 2026-12-05 from the original design notes in
`eval-experiments.md`.

## Context

An experiment compares variants. If a variant's declaration were read loosely, part of
it could be ignored, and the report would credit the wrong change. That would show up
only after the budget was spent.

## Decision

A variant is a delta over the baseline in the fields the context record already stores,
such as model, sampling and system prompt version. Every key is written out. Naming a
field Whorl cannot vary is a compile error in TypeScript and a refusal when a stored
declaration is read. A field the variant sets replaces the baseline's whole value.
Code is named by id, and the host passes a catalog that maps each id to the real
renderer, adapter, policy or step settings function. Miss-policy overrides layer per
tool.

Each variant ends in a recorded state. Only `completed` means every planned trial ran.
Fail-fast abandons a variant whose first trials all fail, counted across all cases.

## Consequences

- The eval run's own context record documents most of what a variant changed.
- A variant cannot half-apply a sampling block and silently move numbers it did not name.
- An abandoned variant never reads as a variant that lost.
- Every variant runs the identical set of cases.

## Options rejected

- **Partial values merged into defaults.** A variant meant to move one number would move
  three.
- **A table of settings keyed by step number.** A turn's shape often depends on what
  earlier steps did, which a table cannot express.
- **Fail-fast per case.** Each variant would end up with a different sample, and the
  comparison would be unfair with nothing saying so.
