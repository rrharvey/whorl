# Stop your agent halfway

<!-- covers: packages/whorl/src/run/recover.ts packages/whorl/src/run/resume.ts packages/whorl/src/log/writer.ts packages/whorl/src/conversation/writer.ts packages/devtools/src/send.ts -->

Servers stop at bad moments. One might run out of memory just after your agent sent an email, and
before anyone wrote down that it did. When the server comes back, was the email sent? If nobody
knows, the agent may send it again.

Whorl is built so that the question at least gets asked. It saves each thing to the
[log](./glossary.md#log) in your database as it happens, in order. When a server starts, it reads
the log and has every conversation back. If a tool was running when the server stopped, the log
says so.

This page has you crash your agent on purpose, just after it sends an email, and look at what
survives. You will see three things:

- **The conversation is still there.** Finished messages are saved as soon as they are complete.
- **The unfinished email is on record.** The model learns that it may or may not have been sent,
  so it can check before trying again.
- **You can carry on.** The turn that was cut off is marked as failed, and the next message works
  as usual.

You will also see what a crash can lose, and what changes when you run your own server in place of
`whorl-dev`.

This is page 5 of 5. It uses the `send_email` tool from
[Give your agent tools](./add-a-tool.md#a-tool-that-asks-first).

## Crash it

Add one line to `send_email`, right after it writes to the outbox:

```ts partial
await appendFile('outbox.txt', `To ${String(to)}: ${String(text)}\n`)
process.exit(1) // pretend the server died here
return 'Sent.'
```

Restart `whorl-dev`, start a conversation, and ask it to email sam@example.com. Approve the call.
The server dies at once, after the email went out and before Whorl heard about it.

Now take the line out again, start `whorl-dev`, and reload the page.

## See what survived

Your conversation is there, up to the moment of the crash. Send "Did that go through?" The page
asks you to send it again, because Whorl first closed the turn the crash cut off. Look at that
turn in the inspector. It is marked `failed`, with the reason: the process ended before the turn
finished.

Then send your message once more, and open its **Request**. In place of the result of
`send_email`, the model reads this:

> the process running send_email ended before its result was recorded, so whether it took effect is
> not known. Check before trying it again.

That is the honest answer. Whorl can't know whether the email left. It can tell the model not to
assume.

## Why Whorl knew

You set `effectful: true` on this tool. Before Whorl runs an effectful tool, it saves the fact that
the tool is about to run, and waits until that is on the disk. So a crash can never hide an effect.
At worst, the log says a call started and never says how it ended.

Some tools are safe to call twice. Many payment and email services accept a key with each request,
and ignore a second request that has the same key. Whorl gives every call one, as
`idempotencyKey` in the second argument to `run`. If your tool passes it on to a service like that,
set `honorsIdempotencyKey: true`. A host that restarts cut-off turns can then run the call again
safely.

## What a crash can lose

| The server stopped            | What you still have                                 |
| ----------------------------- | --------------------------------------------------- |
| While the model was answering | The user's message, but not the half-written answer |
| While a tool was running      | The record that it started, if it is `effectful`    |
| While waiting for approval    | Everything. Approve it after the restart            |
| After the answer was finished | Everything                                          |

## On your own server

`whorl-dev` finds cut-off turns for you. Your own server has to ask, by calling `recoverRuns` for a
conversation before it runs a new turn there. By default that marks the turn as failed, as you saw,
because the user may be long gone. It can also carry the turn on. [Crash recovery in
detail](./crash-recovery.md#recovering-after-a-crash) shows both.

## You have finished the path

Your agent can look things up, ask before it acts, know its user, and survive a crash. Next, you will
probably want one of these:

- **Put it in your own app.** [Hosting](./hosting.md) serves the agent over HTTP, and
  [`examples/web-host`](../examples/web-host) is a small server you can run and copy.
- **Test it.** [Testing without a model](./testing.md) needs no API key.
- **Make it do more.** The [docs index](./README.md) lists a guide for each task.
