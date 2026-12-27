# Glossary

This page defines the words Whorl's docs use with a meaning of their own. Each definition
is one or two sentences, and links to the page that explains the idea in full. The other
pages link a word here the first time they use it, so you can land on any page first and
still follow it.

A few words carry most of the weight. The **log** is where Whorl writes down everything
that happens, as an ordered list of **events** that nobody edits. A **conversation** is
one chat between a user and an agent. A **turn** is one user message and the agent's
answer to it, and Whorl's work on that turn is a **run**. A run is made of **steps**,
each one a model call plus the tool calls its reply asks for. The **host** is your
program, the one that runs Whorl and talks to users.

Most of the other words name a part of that picture. Some name where things are stored,
such as a stream, a blob or a checkpoint. Some name how the prompt is built, such as a
slot, a resolver or the assembly policy. The rest name how you look at what happened
afterward, such as a projection, a trace or the run report.

One word is taught on purpose: **projection**. A projection is a view built from the log,
the way a git working tree is a copy you can delete and rebuild from the commit history.
The log wins every disagreement between them.

The terms are listed in alphabetical order.

### Adapter

The code that sends a rendered request to one model provider and reads the reply as it
streams back. Whorl ships three: `anthropicAdapter`, `openaiAdapter` for OpenAI's
Responses API, and `chatCompletionsAdapter` for hosts that copy OpenAI's Chat Completions.

### Assembly policy

The code that decides what the model sees on each step: which messages, which slots, and
in what order. Whorl ships a default policy, described in
[Changing how the prompt is built](./customizing-the-prompt.md).

### Audit

A projection that keeps a trail of what was done and on whose authority. A versioned
filter decides which events belong in it.

### Blob

Content too large to sit inside an event, stored beside the log and named by the hash of
its bytes. An event points at a blob by that name.

### Block

One unit of a request the assembly policy builds, such as the system prompt or one
message.

### Branch

One line of messages in a conversation's tree. Editing an older message starts a new
branch, and the old one stays in the log.

### Checkpoint

A reader's saved place in a stream: the last event it has fully handled. A projection
saves its output first and its checkpoint second, so a crash never skips an event.

### Compaction

A sub-run that summarizes old messages, so a long conversation still fits the model's
context window. Its cost is recorded like any other run's.

### Content part

The one shape every piece of content takes inside an event: text or bytes held inline,
or a pointer to a blob. Each part carries its size, a hash, its media type and its tags.

### Context record

The `context.assembled` event Whorl writes before each model call. It holds enough to
rebuild the exact request and check it against a hash taken when the request went out.

### Conversation

One chat between a user and an agent, stored as its own stream of events. Its messages
form a tree, so editing an older message starts a new branch.

### Delta

One small piece of a reply that streams in while the model writes it. Deltas go to the
screen and never to the log, because the finished reply is saved as one event.

### Deviation

A choice the assembly policy recorded that the messages alone do not explain, such as a
dropped message. A rebuild applies the recorded deviations, so it never has to make the
choice again.

### Diagnostics

A reader that sends traces, streamed text and faults to a destination you choose. It
never sends content, never slows a run, and keeps nothing.

### Driver

The code that stores the log in one kind of database. Whorl ships drivers for SQLite,
Postgres and memory.

### Effectful tool

A tool that changes something in the world, such as writing a record or spending money.
Whorl writes its `tool.call.started` event to disk before it runs, so a crash always
leaves a record of the attempt.

### Epoch

A number the driver gives each new writer of a stream. When a new writer takes over, the
old writer's next write is rejected, because it carries the old epoch.

### Estimator

The code that measures how large each part of a request is, so the assembly policy can
fit the request to the model's limit.

### Event

A record of one fact, such as "a tool call finished". Events are written once and never
edited.

### Experiment

A run of every case in a dataset under several configurations, several times each, to
see how the scores spread. [Evals](./evals.md) covers datasets and experiments.

### Flush

Writing held events to disk and waiting until the disk confirms them. A crash can lose
any event that has not been flushed.

### Guardrail

Host code that checks a step's reply before the user sees it. It can let the reply
through, change it, or ask the model to write it again. Whorl records its verdict as a
`guardrail.evaluated` event.

### Head

The message where the current branch of a conversation ends. A new message is added
after the head.

### Hook

A function the host gives the agent that runs before a step, such as one that fetches a
user's settings. A hook changes what the model sees only through recorded writes, such
as a slot write.

### Host

Your program: the one that runs Whorl, serves users, and supplies tools, prices and
storage. `whorl-dev` is one host.

### Host record

A row the host keeps about something a tool did outside Whorl's sight, such as a call to
a paid search service. [Recording a tool's outside calls](./host-records.md) covers it.

### Idempotency key

A value that stays the same if a tool call is retried. An effectful tool can use it to
avoid making the same change twice.

### Log

The ordered record of every event, stored in a database and never edited. Everything
else Whorl shows is built from it.

### Metrics

A projection that counts tokens, time and cost for every model call, tool call, step and
run. [Metrics and cost](./metrics.md) covers it.

### Node

One message in a conversation's tree.

### Path

The messages from the start of a conversation to the head, along the current branch. The
model sees the path, never the whole tree.

### Price sheet

The host's rates for each model and each metered service, with a version. The metrics
projection uses it to turn token counts into cost.

### Principal

A stand-in id for whoever a run acts for, issued by the host. Records never hold a name
or an email, and only the host can map the id to a person.

### Projection

A view built from the log, such as the chat history or the cost figures. You can delete
a projection and rebuild it from the log, the way a git working tree is rebuilt from the
commit history.

### Recipe

The part of a context record that lists every choice the assembly policy made. A rebuild
applies the recipe to the same messages.

### Renderer

The code that turns the blocks the assembly policy chose into the bytes one provider
expects. Whorl ships three, one for each [adapter](#adapter), and each has a version such as
`anthropic/messages@8`.

### Replay

Running a recorded turn again under a new configuration, with every tool call answered
from what the tools returned the first time. The recorded run is never changed.

### Resolver

A function the host writes that turns a slot's stored reference into text when the model
needs it. It must return the same text for the same reference and version.

### Run

Whorl's work on one turn, from the user's message to the answer. A run has its own
stream, and one or more steps.

### Run report

One turn's full cost and time, built from the run's events, the metrics rows and the
host's records. [The inspector](./devtools-inspector.md#rows-about-the-whole-run) shows it.

### Scope

The tenant and conversation an event belongs to. Deleting a conversation removes
everything in its scope.

### `seq`

An event's position in its stream, counting up from 1 with no gaps.

### Skill

A named set of instructions the model loads only when a task needs it.
[Skills](./skills.md) covers them.

### Slot

Named state the model sees on every step, kept outside the conversation's messages,
such as a user's settings. [Conversation](./conversation.md) covers slots.

### Step

One model call, plus the tool calls its reply asks for. A run has one or more steps.

### Stream

One ordered list of events in the log. Each conversation has one stream, and each run
has its own.

### Sub-run

A run that another run started, such as a compaction. It has its own events and cost,
and its trace joins its parent's.

### Suspension

A pause in a run while a tool runs outside the process. `resumeTurn` continues the run
when the answer arrives.

### Tag

A label on a content part that says what kind of content it is, such as `user-content`.
Readers decide what to show from the tags, and content with no tags is treated as
sensitive.

### Tenant

One customer's separate space. Its id is a stand-in the host issues.

### Trace

Every event that shares one `traceId`. A sub-run shares its parent's trace, so one trace
covers a whole tree of runs.

### Turn

One user message and the agent's answer to it. Whorl's work on a turn is a run.

### Writer

The one object allowed to add events to a stream at a time. The writer hands out `seq`
numbers and decides when to flush.
