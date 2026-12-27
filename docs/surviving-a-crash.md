# What is stored, and how it survives a crash

<!-- covers: packages/whorl/src/run/resume.ts packages/whorl/src/run/resume-turn.ts packages/whorl/src/run/abandon.ts packages/whorl/src/run/recover.ts packages/whorl/src/run/expire.ts packages/whorl/src/log/writer.ts packages/whorl/src/conversation/writer.ts -->

A server can stop at any moment, in the middle of an answer or just after a tool has sent an
email. This page explains what Whorl has saved by then, what a crash can lose, and how the
conversation carries on afterwards.

Whorl saves a [conversation](./glossary.md#conversation) as a [log](./glossary.md#log), an ordered list kept in your
database. Each entry is an [event](./glossary.md#event), one fact such as "the user said this" or "this tool
started". There is no second copy of the chat history to fall out of step. When a server
starts, it reads the log and has the conversation back.

That gives you three things to rely on:

- **Finished messages are safe.** A user's message is saved before Whorl acts on
  it, and an answer is saved as soon as it is complete.
- **A tool that changes something is always on record.** Whorl saves that it is about to run
  before it runs.
- **The log never has gaps.** Events are saved in order, so if one is there, everything
  before it is too.

This is page 4 of the [reading path](./start-here.md#the-reading-path).

## What a crash can lose

Suppose the server stops part way through a [turn](./glossary.md#turn). What is left depends on when:

| The server stopped            | What the log holds afterwards                              |
| ----------------------------- | ---------------------------------------------------------- |
| While the model was answering | The user's message, and that a request went out            |
| While a tool was running      | That the tool started, if it is one that changes something |
| After the answer was finished | The answer                                                 |

The half-written answer in the first row is gone. The pieces of text that stream to the
screen are never saved one by one, because the finished answer normally repeats them.

```mermaid
flowchart LR
  turn[A turn] -->|each fact, in order| log[(Log in your database)]
  turn -->|text as it is written| screen[The user's screen]
  log -->|read when a server starts| back[The same conversation]
```

## Tools that change something

A tool that looks up the weather can safely run twice. A tool that sends an email cannot. So
you tell Whorl which kind each tool is by setting `effectful: true` on the ones that change
something.

Before an effectful tool runs, Whorl saves the fact that it is about to, and waits for the
disk. If the server then dies, the log shows the tool started and never finished. Nobody can
tell from that whether the email went out, but you know to check. Without the record, you
would not know there was a question.

Some tools can be made safe to repeat. Whorl gives every call a key that stays the same if
the call runs again, and a service that remembers keys can ignore the second one. Set
`honorsIdempotencyKey: true` on a tool that works this way.

## After a restart

A turn that was cut off does not finish by itself. When your server starts, it asks Whorl to
find those turns by calling `recoverRuns` for a conversation before running a new turn there.
`whorl-dev` does this for you.

By default Whorl marks the turn as failed and runs nothing again, because the user may be long
gone. The conversation stays usable. The next time the user writes, the model sees which tool
calls did not finish, and can check before it tries again. A server can also ask Whorl to
[carry the turn on](./crash-recovery.md#carrying-the-run-on), which suits an agent that works
with nobody watching.

A turn that was waiting for a person, such as for an approval, is not a failure. It has been
saved in full, and carries on when the answer arrives.

## When two things write at once

A user may have the same conversation open in two tabs and write in both. Whorl accepts the
first message. The second tab is told that the conversation has moved on, so it can show the
latest messages and let the user try again. Nothing is overwritten.

The same care applies to servers. Only one process at a time may write to a conversation. If a
second one takes over, the first one's next write is refused, so the two can never mix up the
log.

[Crash recovery in detail](./crash-recovery.md) covers all of this for people who run their
own server.

Next on the reading path: [Seeing what happened](./seeing-what-happened.md).
