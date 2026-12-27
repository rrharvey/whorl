# The dev tools

<!-- covers: packages/devtools/src/** packages/devtools/ui/src/** -->

While you build an agent you want to talk to it and see what it did. The dev tools do both. They
come in one package, `@rharvey/whorl-devtools`, with two commands:

- **`whorl-dev`** is a small server you run on your own computer. It opens your agent in the
  browser, with the chat on one side and everything that happened on the other. This is the one you
  will use every day.
- **`whorl`** prints the same information in the terminal, as JSON. It suits scripts, and coding
  agents that look into a problem for you.

[Run your first agent](./start-here.md) sets up `whorl-dev` from nothing, and [the
inspector](./devtools-inspector.md) has a page of its own.

**You can chat with your agent in `whorl-dev`, or in your own app.** To use your app, run
`whorl-dev` next to it, and watch each step appear as it happens.
[Watch your app in the dev tools](./devtools-beside-your-app.md) shows how.

## Before you point it at real data

- **It has no login and hides nothing,** so it answers only your own computer unless you tell it
  otherwise.
- **Looking is always safe.** Sending a message, archiving or deleting is not, when another server
  is running the same conversation. Those three take the conversation over, and the other server's
  work on it fails.

## Which tool answers which question

| Question                             | Where to look                                                     |
| ------------------------------------ | ----------------------------------------------------------------- |
| What did the model see on this step? | A model call's Request in the inspector, or `whorl runs request`  |
| Does the record match what was sent? | The same place, or `whorl runs verify`                            |
| What did this message cost?          | The run's row in the inspector, or `whorl runs report`            |
| Where did the time go?               | The bars in the inspector, and the Time line at the end of a run  |
| How did it fit in the whole request? | Your tracing service, through [OpenTelemetry](./opentelemetry.md) |
| Why did a run fail?                  | The run's row in the inspector                                    |
| Is anything stuck?                   | `whorl health`                                                    |
| Who did this?                        | The [audit trail](./event-log.md#the-audit-trail)                 |

## The browser screen

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./images/devtools-chat-dark.png">
  <img src="./images/devtools-chat-light.png" alt="The Whorl dev tools: a chat on the left, and on the right each step of the run with its cost, its time and the full request the model was sent">
</picture>

Your conversations are on the left, the chat is in the middle, and the inspector is on the right.
"Events" at the top shows the raw list of everything recorded.

- **Start a conversation** by typing a name under "New conversation" and pressing Start. Leave the
  box empty and it makes a name up. With
  [several agents](./serving-several-agents.md#several-agents-in-whorl-dev), you pick one here.
- **Reply from an old message** with "Reply here". This starts a new branch, and the old one stays.
- **Answer a waiting tool** in the inspector, under "Waiting for an answer". A tool that needs
  [approval](./approving-tool-calls.md) shows Approve and Decline.
- **Find an old conversation** with the search box, which looks through every message. The list
  shows the 50 newest, and "Show more" adds 50.
- **Archive** hides a conversation from the list. Tick "Show archived" to see it again.
- **Delete** erases it for good, with its files and recorded outside calls. If part of your setup is
  still reading it, "Finish erasing" tries again
  ([Deleting a conversation](./deleting-a-conversation.md)).

In the chat, each tool call is one line, and each answer ends with a line for its run. Click either to
see its detail in the inspector, which also has the time, tokens and cost. A reply that a [check](./checking-a-reply.md) looked at has a badge, such as
`checked` or `replaced`.

`whorl-dev` also tests your code as it runs. A [step settings](./step-settings.md) function or a
[resolver](./customizing-the-prompt.md#resolvers) that gives two different answers to the same
question fails the turn, because it would make past requests impossible to rebuild.

The files it keeps beside your database are the [secret key](./secret-key.md), which you must keep,
and `<database>.versions.json`, which you can delete.

## What the terminal prints

`whorl-dev` prints a line as each thing happens in a conversation you hold there:

```text
09:14:02  amber-heron-4821  turn started (weather)
09:14:04  amber-heron-4821    model claude-sonnet-5  1.9s  [1,204 in (1,100 cached), 88 out, 0.0019 USD]
09:14:04  amber-heron-4821    tool get_forecast  212ms
09:14:06  amber-heron-4821    model claude-sonnet-5  1.6s  [1,310 in (1,204 cached), 102 out, 0.0022 USD]
09:14:06  amber-heron-4821  turn completed in 3.8s [2 model calls, 1 tool call, 2,514 in, 190 out, 0.0041 USD]
```

A failure is red and says why. A retry, a refused tool call or a changed reply is yellow. Messages
and tool arguments are never printed, though an error message can quote them. `--quiet` prints only
the red and yellow lines.

### When a version was not bumped

Hooks, resolvers and reply checks have a [version](./configuring-an-agent.md#versions) that you
change when you change their code. If you forget, `whorl-dev` says so when it starts:

```text
guardrail "tone" changed but its version is still "1". Bump the version if it behaves differently, so new runs can be told from old ones.
```

If the change made no difference, leave the version alone. You are told once for each change. It
looks only at the function's own text, so it misses a change in a helper the function calls.

## The whorl command

`whorl` opens the database itself, so no server has to be running. Give it
`--config whorl.config.ts` to use the same database and prices as `whorl-dev`.

| Command                                              | What it prints                                  |
| ---------------------------------------------------- | ----------------------------------------------- |
| `whorl tenants`                                      | Tenants, with names and last activity           |
| `whorl conversations list`, `show`                   | Conversations, or one conversation's messages   |
| `whorl conversations cost`, `report`                 | A conversation's cost and time                  |
| `whorl conversations archive`, `unarchive`, `delete` | Hide a conversation, bring it back, or erase it |
| `whorl runs list`, `trace`                           | A conversation's runs, or one run step by step  |
| `whorl runs cost`, `report`, `score`                 | One run's cost, time and scores                 |
| `whorl runs request`, `verify`, `slots`              | What the model was sent, and whether it matches |
| `whorl runs suspended`                               | What a waiting run is waiting for               |
| `whorl health`                                       | Stuck runs, expired waits and slow readers      |
| `whorl replay`, `whorl compare`                      | Run a message again, and compare two runs       |

It exits with 0 when the answer is good, 1 when it isn't, such as a request that doesn't match, and
2 when it couldn't run. `whorl conversations list` takes `--search`, `--agent`, `--since` and
`--limit`, and prints how many matched.

If your log is in Postgres, write a short script that calls `runCli` with an `openDriver` function
that opens your own driver. `createDevtoolsServer` starts the browser version the same way.

## Open issues

- Missing dev tools views, promote to case, and annotate
  ([#64](https://github.com/rrharvey/whorl/issues/64))
- Review skill for the CLI ([#65](https://github.com/rrharvey/whorl/issues/65))
