# The context record

<!-- covers: packages/whorl/src/run/events.ts packages/whorl/src/run/statement.ts packages/whorl/src/run/policy.ts -->

When an agent says something odd, the first question is what the model was told. Whorl writes that
down before every call to the model, in an event named `context.assembled`. Most people read it in
the dev tools, by opening a model call's [Request](./devtools-inspector.md#request). This page is for
anyone reading the record itself.

The record doesn't hold the request. It holds everything needed to build the request again, and a
hash of the exact bytes that were sent. So Whorl can show you a past request and prove that it is
the one the model received.

## Checking a past request

To show you a past request, the dev tools build it again, hash the result, and compare. There are
three outcomes:

- **It matches.** What you see is exactly what the model received.
- **It doesn't match.** Something changed that shouldn't have, and the dev tools warn you.
- **It can't be checked.** Something the request was built from is gone, such as a slot's source
  text or an older version of your policy.

`whorl runs verify <runId>` checks every step of a run from the terminal.

## What the record holds

[`ContextAssembledPayload`](./reference/api/@rharvey/whorl/run.md#contextassembledpayload) lists
every field. The system prompt is saved in full, and it can't be marked secret, so keep passwords
and personal details out of your prompts.

## Full text and pointers

The system prompt, tools, slots and skills are written in full on a run's first step, whenever they
change, and every 20 steps after that. The steps between hold a hash and the `seq` of the event with
the full text. `restatementSteps` changes how often.

## Choices the messages don't explain

`deviations` lists each thing Whorl did to this request that you couldn't work out from the
messages:

| Kind                             | What happened                                                  |
| -------------------------------- | -------------------------------------------------------------- |
| `evicted`                        | Old messages were left out to fit the size limit               |
| `kept-through-compaction`        | A tool result stayed after a summary took its neighbors' place |
| `slot-budget-evicted`            | A slot had more values than its `budget` shows                 |
| `slot-member-drifted`            | The text behind a slot's reference has changed                 |
| `unpaired-tool-call:synthesized` | A tool call with no answer was given an error result           |
| `unpaired-tool-call:dropped`     | A tool call that was cut off halfway was left out              |
| `proposal-hook-skipped`          | A hook marked `bestEffort` threw, and the step went on         |

A newer version of Whorl may add kinds, so code that reads them should keep one it doesn't know.
