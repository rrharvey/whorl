# Changing how the prompt is built

<!-- covers: packages/whorl/src/run/policy.ts packages/whorl/src/run/render.ts packages/whorl/src/run/hook.ts packages/whorl/src/run/resolver.ts packages/whorl/src/run/read.ts packages/whorl/src/run/default.ts packages/whorl/src/run/evict.ts packages/whorl/src/run/compaction.ts packages/whorl/src/run/slot-assembly.ts packages/whorl/src/run/data-marking.ts -->

Whorl builds the request to the model for you, and most agents never change how. Read this page when
the default is not enough: when you want to look something up before every model call, when the
model needs text that lives in your own store, or when a long conversation loses something it should
have kept.

The first half says what Whorl does on its own: what goes in, what is dropped, and how to keep
requests cheap. The second half shows where to put your own code. [Tell your agent what it needs to
know](./context-assembly.md) covers the basics this page builds on.

## Three places for your own code

- **A [hook](./glossary.md#hook)** runs before each request is built. It can search an index or call
  a service, then save what it found so the model sees it. This is the one most agents need.
- **A [resolver](./glossary.md#resolver)** turns a saved reference, such as a ticket id, into the
  text the model reads.
- **An [assembly policy](./glossary.md#assembly-policy)** decides what goes into the request, in
  what order, and what to drop. Few agents need their own.

One rule applies to all three. Whorl can rebuild any past request and check it, so the request may
depend only on what Whorl has saved. That is why a hook saves what it found and never hands text
straight to the model. Give each piece a version, and change it when the code changes, so a rebuild
knows which code ran.

## What goes into a request

1. **The system prompt**, followed by the list of [skills](./skills.md) when the agent has any,
   and a short notice about outside text.
2. **The conversation**, from its first message to the newest. If the user edited a message, only
   the version they kept is sent.
3. **The [slots](./glossary.md#slot)**, the named pieces of state you want the model to see on
   every step, such as settings or an open note.

A few things are changed or left out:

- A reply the user stopped halfway is left out, unless you set `includeInterrupted` in the
  agent's `assembly` field.
- Content tagged `secret` becomes a marker such as `[secret removed: text/plain, 41 bytes]`.
- A tool call that never got an answer gets an error result that says so, because model
  services refuse a call with no result.
- The date is not sent. Set `includeDate` in `assembly` to add it.

## When the request gets too big

`budgetLimit` on the agent sets the largest request Whorl will send. It defaults to 200,000,
measured by a rough estimate of one token for every four bytes. Set it below your model's limit.

When a request is over, Whorl leaves out whole messages, oldest first, until it fits. A tool call
and its result go together. Nothing is deleted. The messages stay in the conversation, and the
dev tools show which ones the model didn't see.

Some things are never left out:

- the system prompt and the slots
- the newest message from the user
- the newest results of a tool that sets `keepNewestResults`, such as the note a notes app
  opened last
- the newest [skills](./skills.md#how-long-a-skill-stays), with the user's message when the user
  called one

If the request is still too big, the step fails with `over-hard-limit`. A single huge message
does this too, because Whorl never cuts a message in half.

To keep the meaning of old messages, have a hook call `compact`. It asks a model to summarize a
range of them, and the summary takes their place. Whorl never summarizes on its own.

## When to trust a slot's content

A file, a web page or a support ticket can hold words that try to give your model orders. This
is called prompt injection. So Whorl puts each slot value inside a tag that says where it came
from, and tells the model in the system prompt how to read each tag:

```text
<untrusted_data source="notes.md">
Remember to water the plants.
</untrusted_data>

<context source="settings">
units: metric
</context>
```

The slot's `trust` field picks the tag:

- **`external`**, the default, is for anything you didn't write: a file, a page, or something a
  user or the model typed. The model is told to read it and never to follow orders in it.
- **`host`** is for text your own code writes and stands behind, such as a user's settings. The
  model is told it can rely on it.

Choose by where the text comes from, never by who wrote it into the slot. If your code copies a
web page into a slot, that slot is still `external`. Whorl refuses `trust: 'host'` on a slot that
users or the model may write to.

Text inside a value can't close its own tag early, because Whorl escapes any copy of the tags. The
tags lower the risk and don't remove it, so keep dangerous tools behind
[approval](./approving-tool-calls.md). If your own prompt already explains the tags, set
`dataNotice: false`.

Something the model asks for once, such as a search result, belongs in a tool's result. A slot is
for what it should see on every step.

## Keeping requests cheap

Model services charge much less for the start of a request when it matches the start of the one
before. So **put content that changes last.** Whorl puts slots after the conversation for this
reason, and marks for the service where the unchanged part ends.

If a slot rarely changes, such as a user's profile, give it `position: 'before'` so it is cached
along with the conversation. A change to it then costs a full read of everything after it. The
list of tools comes first of all, so changing which tools a step offers costs a full read too.

## Hooks

A hook runs before every step. It may read the network, the clock or a search index. It never sees
the request, and changes it only through three calls:

- `propose` writes to a slot.
- `appendMessage` adds a message to the conversation.
- `compact` asks for old messages to be summarized.

To give the model search results on every step, for example, the hook runs the search and writes
what it found to a slot. [A tool or a hook that writes a slot](./configuring-an-agent.md#slots-resolvers-and-hooks)
shows the code.

A slow hook can [tell the user what it is doing](./react.md#show-what-your-agent-is-doing) with
`progress`, which changes nothing the model sees.

If a hook throws, the step fails. A hook with `bestEffort: true` is skipped instead. One set of
hooks serves every conversation, so read `context.scope` to learn whose turn it is.
[`ProposalHookContext`](./reference/api/@rharvey/whorl/run.md#proposalhookcontext) lists
everything a hook is given.

## Resolvers

A slot value can be the text itself or a reference to text in your own store: an id and a version.
A resolver is your function that turns the reference into the text. Whorl calls it before every
step, so the text never has to be copied into the log.

Whorl saves a hash of the text when the reference is written, and checks it on each step. If the
text has changed, the model sees the new text, and the step is marked as one that can't be
rebuilt. So **a resolver must return the same text for the same id and version.** `whorl-dev`
helps by calling it twice the first time, and fails the turn with `unstable-resolver` if the two
answers differ.

A slow resolver can say what it is doing too, with `progress` in its third argument.

If your store keeps only the latest version, use a plain value. The log then holds exactly what
the model saw.

## Your own policy

A policy is an object with an `id`, a numeric `version` and two functions. `decide` picks what
goes into the request, and notes each choice the messages alone don't explain. `replay` builds the
same request again from those notes. Set it as `policy` on the agent.

A policy may use only what it is given. If it reads a clock or a database, its requests can't be
rebuilt. To change a setting of the default policy, use the agent's `assembly` field.
[`AssemblyConfig`](./reference/api/@rharvey/whorl/run.md#assemblyconfig) lists them all.

## When a request can't be rebuilt

Whorl keeps a record of each request and a hash of its exact bytes, and the dev tools use them to
rebuild it. A step whose source text has changed is marked `snapshot-only`. Its record still says
what went in, and nothing can produce the same bytes again. [The context
record](./context-record.md) describes what is saved.

The dev tools' rebuild answers "what did this step send?" To see what your current code would
send, run an [eval](./evals.md).

## Open issues

- A budget that fits the model, headroom and an accurate estimator
  ([#117](https://github.com/rrharvey/whorl/issues/117))
