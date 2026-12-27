# Streaming and interruption

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/run/model.ts packages/whorl/src/http/run-bus.ts -->

A reply appears on the user's screen while the model is still writing it. If the connection
drops or the user presses stop, they have already read part of an answer that was never
finished. This page explains how a client puts the pieces of a reply in order, and what
Whorl records when a reply stops early.

Whorl sends a client two kinds of [events](./glossary.md#event). Durable events are saved in the [log](./glossary.md#log),
the ordered list Whorl keeps on disk. Transient events go only to clients connected right
now. They are [deltas](./glossary.md#delta), the small pieces of a reply as the model writes it. A transient
event may be dropped, because a later durable event repeats every fact it carries.
[`crash-recovery.md`](./crash-recovery.md#durable-and-transient-events) explains that rule.

This page covers two things that follow from it:

- **Order.** Transient events have no place in the log's numbering. Each delta instead
  carries the id of the model request it belongs to and its own counter. A client can
  put deltas in order and spot a gap.
- **Interruption.** When a response fails or the user stops it, the user may already
  have seen some text. Whorl records that text on the `model.response.failed` event, and
  also as a message marked `interrupted`. The log then agrees with what the user saw.

Durable events reach a client through the log, never on the live channel, so a client
never gets one twice.

## How deltas stay in order without `seq`

Each delta carries two fields:

- `anchorId` names the model request being streamed. It is the `id` of the
  `model.request.started` event.
- `deltaIndex` counts from 0 for each anchor, with no gaps as Whorl sends them.

A reader that sees a gap in `deltaIndex` is seeing merged or dropped deltas. That is
allowed.

Whorl streams three kinds of delta, and all three anchor on the model request:

- `model.output.delta`: the text of the reply.
- `model.reasoning.delta`: the model's readable reasoning.
- `tool.arguments.delta`: the arguments of a tool call. They arrive while the model is
  still answering, before the tool call exists. The `toolCallId` field on the event
  envelope, the wrapper every event shares, says which call they belong to.

All three kinds share one counter under their anchor, so a reader can tell whether a
reasoning delta came before or after the text beside it. Deltas have no order across
anchors. Durable events say which response follows which, so nobody can build state from
deltas alone.

## Interruption: partial output becomes a fact

A response that fails partway, or that the user stops, may already have shown the user
some text. Whorl writes it as `model.response.failed` followed by `run.failed`, and the
failure event carries:

- the partial output, as [content parts](./glossary.md#content-part)
- `deltaCount`, the number of deltas the [adapter](./glossary.md#adapter) received from the provider

A client can compare that number with what it displayed. The partial output is bounded
by one response, never by the length of the [run](./glossary.md#run).

**The partial output also becomes a message in the [conversation](./glossary.md#conversation), marked
`interrupted`.** Whorl appends that message only when some output arrived. A user may
say "continue where you stopped", and content that lives only on an event cannot go into
a prompt.

The [assembly policy](./glossary.md#assembly-policy) is the code that builds each request to the model. The default
policy leaves an interrupted message out. A [host](./glossary.md#host) turns it on with `includeInterrupted`
in the policy's configuration, and Whorl records that setting. The copy on the event
stays either way.

On a [step](./glossary.md#step) that a [guardrail](./glossary.md#guardrail) checks, or that has a
[reply schema](./structured-replies.md), the user saw no streamed text. On such a step, Whorl keeps the
partial text off the message and stores it only on the event, tagged `internal`.

**Signed reasoning.** Some providers require a signed reasoning block, the model's
thinking plus the provider's signature, to continue a [turn](./glossary.md#turn). For those providers, the [block](./glossary.md#block) is part of the conversation. It
travels on `message.appended`, in the message's `reasoning` field, labelled with the
provider it belongs to. `model.reasoning.delta` then repeats nothing new.
