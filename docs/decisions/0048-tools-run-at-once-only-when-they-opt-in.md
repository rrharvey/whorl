# 0048. Tool calls run at the same time only when each tool opts in

**Status:** accepted. Recorded on 2026-12-05, when read-only tools gained `concurrent`.

## Context

A model often asks for several calls in one step, such as a forecast for three cities.
The loop ran them one at a time, in the model's order, so the step took as long as the
calls added up. Most such calls only read, and they could overlap. But a read-only tool
can still be unsafe to overlap. It might call a service with a tight rate limit, or share
one connection that takes one request at a time. `effectful: false` says that a call
changes nothing. It says nothing about whether two calls can run at once.

## Decision

A read-only tool declares `concurrent: true` to let its calls run beside others. The type
refuses the field on an effectful tool, and the parser refuses it on an effectful or a
client-side tool. Calls in a row whose tools all set it form a batch:

- Every `tool.call.requested` of the batch is written first, in the model's order.
- Each call writes `tool.call.started` when it gets one of the run's `toolConcurrency`
  places, which default to 4. The event names the whole batch and the limit.
- Every handler reads the path from before the batch.
- Once every handler has finished, the outcomes are written in the model's order. Then
  each call's `tool` node and slot writes follow, call by call in that order. The first
  ending in the model's order wins.

A call the framework denies, a client-side call, an effectful call, and a call to a tool
without `concurrent` each run alone and end the batch before them. A run with a fulfiller
batches nothing.

## Consequences

- A host that sets nothing sees no change, in behavior or in the bytes it records.
- A step with a batch takes about as long as its slowest call, up to the limit.
- A handler in a batch does not see the results of the calls beside it, even ones that
  finished first.
- A client reads a fast call's result only after the slowest call of its batch, because
  the results reach the conversation in the model's order.
- A crash mid-batch can leave several read-only calls open at once. Each one reconciles
  to `re-execute`, the same as a single read-only call.
- The report times a batched call from its own `tool.call.started`, because its outcome
  is written after the whole batch.
- Nothing names the call that started a run beneath, so the report cannot place one that
  started inside a batch, and leaves it loose. The same goes for a host record that
  names no call.

## Options rejected

- **Run every read-only call at once.** A tool that is safe to repeat is not always safe
  to overlap, and the host would find out from a failure in production. An opt-in means
  nothing changes until a tool's author says the tool can take it.
- **Run effectful calls at once too.** An effectful call's intent record reaches the disk
  before it runs, so that a crash leaves a record of what may have happened. Overlapping
  effects would make the order of those effects the scheduler's choice, not the model's.
- **Write each outcome as its call finishes.** The log would hold a step's results in an
  order that changes from run to run, and a crash between two commits could leave a later
  call's `tool` node on the conversation without an earlier one's.
- **Batch under a fulfiller.** A replay answers from a record, so it has little time to
  save, and its log would no longer line up event by event with the run it replays.
  [#182](https://github.com/rrharvey/whorl/issues/182) tracks the question.
