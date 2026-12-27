# See what your agent did

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/conversation/writer.ts packages/devtools/ui/src/views/** -->

You asked your agent for the time, and it answered. Between your message and that answer it called
the model twice and ran a tool. This page shows you where to see each of those things, and what
Whorl calls them.

You will meet three words here that the rest of the docs use all the time. A **turn** is one message
from a user and everything the agent does to answer it. A **step** is one call to the model, plus
any tools that call asked for. An **event** is one entry in Whorl's record of what happened, such as
"the tool started".

This is page 2 of 5. It uses the agent from [Run your first agent](./start-here.md).

## Where to look

The screen you chatted on has two halves. The chat is on the left. The **Inspector** on the right
lists the same conversation as a series of rows you can open. It shows what the model was sent, what
it answered, how many tokens each call used, and how long each part took.

Whorl can show you this because it writes down each thing as it happens, in a list kept in your
database. That list is called the [log](./glossary.md#log). The chat, the inspector and the token
counts are all read from it, so they always agree with each other. Nothing in the log is edited
later, so it stays a true history of what happened.

## Open the turn

Go back to the conversation you started, where you asked "What time is it in Lisbon?" In the
inspector, open **run 1**. A run is the log's name for the work Whorl does on one turn.

You will see two **model** rows with your **tool** row between them. Each model row is a step:

```mermaid
flowchart LR
  message([Your message]) --> one[Step 0: the model asks for the time]
  one --> tool[current_time runs]
  tool --> two[Step 1: the model reads the time and answers]
  two --> answer([The answer])
```

- **Step 0.** Whorl sent the model your instructions, your message and the list of tools. The
  model can't run anything itself, so it replied with a request: call `current_time`.
- **`current_time`.** Whorl ran your function. Open the row to see what it returned.
- **Step 1.** Whorl called the model again, this time with the tool's result included. The
  model had what it needed, so it answered, and the turn ended.

Every turn is this loop. A simple question takes one step. A harder one can take many, because
Whorl keeps going around until the model answers without asking for a tool.

## Read what the model was sent

Open the second **model** row, then **Request**. This is everything the model read before it answered, in
order: your instructions, your message, its own request for the tool, and the time the tool
returned.

This is the first place to look when an agent says something strange. The answer is usually
here: a missing fact, a vague instruction, or a tool that returned something you did not
expect.

The other rows under it tell you the rest:

| Row                            | What it answers                                    |
| ------------------------------ | -------------------------------------------------- |
| Response                       | What did the model say, and why did it stop?       |
| Usage and timing               | How many tokens, at what cost, in how long?        |
| Changes since the last request | What is different from the last thing it was sent? |

Costs read `no price` until you give `whorl-dev` a price list, because Whorl ships no prices.
[Showing what it costs](./configuring-an-agent.md#showing-what-it-costs) has an example.

## Look at the log

Press **Events** above the chat. This is the log itself, one entry for each thing that
happened. For your turn, these are the ones to notice:

| Event                      | What it says                                 |
| -------------------------- | -------------------------------------------- |
| `message.appended`         | A message joined the conversation            |
| `run.started`              | Whorl began work on the turn                 |
| `context.assembled`        | What went into the next request to the model |
| `model.response.completed` | The model finished, and the tokens it used   |
| `tool.call.completed`      | What the tool returned                       |
| `run.completed`            | The turn ended                               |

You will rarely need to read the log directly. It matters because of what it makes possible.
A server that restarts gets its conversations back by reading the log, and the last page of
this guide shows that happening.

## How a turn can end

Most turns end with an answer. Two other endings are normal:

- **It fails.** The model's provider may be down, for example. The run's row turns to `failed`
  and gives the reason.
- **It pauses.** Some tools wait for a person to say yes. The turn stops there and carries on
  when the person answers. You will build one of these on the next page.

A tool that fails does not end the turn. The model reads the error and can try something else.

The [dev tools page](./devtools.md) covers the rest of the screen.

Next: [Give it tools](./add-a-tool.md).
