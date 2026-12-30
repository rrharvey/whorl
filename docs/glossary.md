# Glossary

Whorl's docs use some words in a way of their own. This page says what each one means, in a sentence
or two. Other pages link here the first time they use a word.

Start with these. The **log** is where Whorl writes down everything that happens, as a list of
**events** that nobody edits. A **conversation** is one chat between a user and an agent. A **turn**
is one message from the user and the agent's answer to it, and the work Whorl does to answer is a
**run**. A run is made of **steps**, and each step is one call to the model and the tools it asks
for.

Three more turn up often. A **slot** is a piece of state the model always sees, such as the user's
settings. A **hook** is code of yours that runs before each step. The **host** is the program that
runs your agent: `whorl-dev` while you build it, and your own server after that.

The rest are for looking up.

### Adapter

The code that sends a request to one model service and reads the answer. Together with a renderer it
makes a provider.

### Assembly policy

The code that decides what goes into each request and what to leave out. Few agents need their own
([more](./customizing-the-prompt.md#your-own-policy)).

### Audit trail

A lasting record of which tools ran, who approved them, and for whom
([more](./event-log.md#the-audit-trail)).

### Blob

A file or large text saved beside the log. Events point to it.

### Branch

One line of messages in a conversation. Editing an old message starts a new branch and keeps the old
one.

### Checkpoint

How far a reader has got through the log. In the [client protocol](./client-protocol.md)'s test
files, a point where you compare your client's state.

### Compaction

Replacing old messages in the request with a summary. The messages stay in the conversation.

### Context record

The event that says what went into one request, so it can be rebuilt and checked
([more](./context-record.md)).

### Conversation

One chat between a user and an agent, with all its branches ([more](./conversation.md)).

### Delta

A small piece of an answer, sent to the screen while the model is still writing.

### Deviation

A choice Whorl made about a request that the messages don't explain, such as leaving out an old one.

### Driver

The code that saves the log in one kind of database ([more](./storage.md)).

### Effectful tool

A tool that changes something, such as sending an email. Marked `effectful`, it is saved in the log
before it runs.

### Event

One entry in the log, such as "a tool finished" ([more](./event-types.md)).

### Guardrail

Your code that reads a reply before the user does ([more](./checking-a-reply.md)).

### Head

The newest message on the branch the user is on. New messages go after it.

### Hook

Your code that runs before each step, often to look something up for the model
([more](./customizing-the-prompt.md#hooks)).

### Host

The program that runs your agent, such as `whorl-dev` or your own server.

### Idempotency key

A value that stays the same if a tool call is repeated, so the service it calls can ignore the
second one.

### Log

The list of everything that happened, saved in your database ([more](./event-log.md)).

### Node

One message in a conversation's tree.

### Path

The messages from the start of a conversation to the head. This is what the model sees.

### Price sheet

Your list of what each model costs ([more](./metrics.md#prices)).

### Principal

The person a run is for, as an id from your own app. Never a name or an email.

### Projection

Code that reads the log and works something out from it, such as costs. It can always be built again
from the log.

### Provider

One model service, and the piece of Whorl that talks to it, such as `anthropicProvider()`.

### Recipe

What the context record holds: everything needed to build a request again.

### Renderer

The code that writes a request in the form one model service expects.

### Replay

Running a recorded message again with a change, using the recorded tool results
([more](./evals.md)).

### Resolver

Your function that turns a slot's reference into text
([more](./customizing-the-prompt.md#resolvers)).

### Run

The work of answering one message, from start to finish.

### `seq`

An event's number in its stream, counting from 1.

### Skill

Instructions that reach the model only when it asks for them or a person calls them
([more](./skills.md)).

### Slot

A named piece of state the model sees on every step ([more](./context-assembly.md)).

### Step

One call to the model, and the tools it asks for.

### Stream

One ordered list of events. Each conversation has one, and so does each run.

### Sub-run

A run that another run started, such as one that writes a summary.

### Tag

A label on a piece of content that says what it is, such as `user-content` or `secret`.

### Tenant

One of your customers, kept apart from the rest ([more](./access-control.md)).

### Trace

Everything that happened because of one request, shown together.

### Turn

One message from the user and the agent's answer.

### Writer

The one object that may add events to a stream at a time.
