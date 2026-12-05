# Streaming and interruption

Read this page if you build a client that shows a reply as the model writes it. Whorl sends two kinds
of [events](./glossary.md#event). Durable events go into the [log](./glossary.md#log), the ordered list of events Whorl keeps on
disk. Transient events go only to clients connected right now. They are [deltas](./glossary.md#delta), the small
pieces of model output that stream in as the model writes. A transient event may be
dropped, because a later durable event repeats every fact it carries.
[`surviving-a-crash.md`](./surviving-a-crash.md) explains that rule.

This page covers two things that follow from it:

- **Order.** Transient events have no place in the log's numbering. Each delta instead
  carries the id of the model request it belongs to and its own counter. A client can
  put deltas in order and spot a gap.
- **Interruption.** When a response fails or the user stops it, the user may already
  have seen some text. Whorl records that text on the `model.response.failed` event, and
  also as a message marked `interrupted`. The log then agrees with what the user saw.

A client can rely on one more thing. Durable events reach a client through the log,
never on the transient channel. The HTTP host sends only transient events on its live
channel. If it sent durable events there too, a connected client would get each durable
event twice. A client therefore draws durable facts from the log, and deltas from the
live channel.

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

All three kinds share one counter under their anchor. They are all output from one
request. With one counter, a reader can tell whether a reasoning delta came before or
after the text beside it. Separate counters would hide that.

Transient events have no order across anchors, on purpose. Durable events say which
response follows which. Because transient events are ordered only within an anchor,
nobody can build state from the transient channel alone. That is the intent.

## Interruption: partial output becomes a fact

A response that fails partway may already have shown the user some tokens. Whorl writes
a response the user stopped the same way, as `model.response.failed` followed by
`run.failed`. The tokens the user saw would otherwise land in no durable event. This is
the one case where transient events stop being redundant. Without a repair, the log and
the user's screen would disagree about what the user saw.

Whorl repairs it like this. The `model.response.failed` event carries:

- the partial output, as [content parts](./glossary.md#content-part)
- `deltaCount`, the number of deltas the [adapter](./glossary.md#adapter) received from the provider

A client can compare that number with what it displayed. The partial output is bounded
by one response, never by the length of the [run](./glossary.md#run).

**The partial output also becomes a message in the [conversation](./glossary.md#conversation), marked
`interrupted`.** Whorl appends that message only when some output arrived. We did this
for two reasons. "Continue where you stopped" is a normal thing for a user to say, and
content that lives only on an event cannot go into a prompt. And the conversation store
builds message content from `message.appended` alone. If the content lived only on the
failure event, the store would also have to read that event.

The [assembly policy](./glossary.md#assembly-policy) is the code that builds each request to the model. The default
policy leaves an interrupted message out. A [host](./glossary.md#host) turns it on with `includeInterrupted`
in the policy's configuration, and Whorl records that setting. The copy on the event
stays either way. The record of what the user saw therefore does not depend on the
conversation keeping the message.

On a [step](./glossary.md#step) that a [guardrail](./glossary.md#guardrail) checks, the user saw no streamed text. A guardrail is host
code that checks each reply before the user sees it. On such a step, Whorl keeps the
partial text off the message and stores it only on the event, tagged `internal`.

**Signed reasoning.** Some providers require a signed reasoning block, the model's
thinking plus the provider's signature, to continue a [turn](./glossary.md#turn). A turn is one user message
and the agent's reply. For those providers, the [block](./glossary.md#block) is part of the conversation. It
travels on `message.appended`, in the message's `reasoning` field, labelled with the
provider it belongs to. `model.reasoning.delta` then repeats nothing new.
