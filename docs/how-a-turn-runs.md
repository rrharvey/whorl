# How a turn runs

<!-- covers: packages/whorl/src/run/loop.ts packages/whorl/src/run/time-limit.ts packages/whorl/src/run/writer.ts packages/whorl/src/conversation/writer.ts examples/chat/** -->

A user sends a message, and a few seconds later the agent answers. Whorl calls that one
[turn](./glossary.md#turn). This page follows a turn from start to end, so you know what your agent is doing
in between and what Whorl writes down about it.

A turn is a loop. Whorl sends the conversation to the model. If the model answers, the turn
is over. If the model asks for a tool, Whorl runs the tool, adds the result to the
conversation, and asks the model again. Each trip around the loop is a [step](./glossary.md#step): one call
to the model, plus any tools it asked for.

As the turn goes, Whorl writes down each thing that happens as an [event](./glossary.md#event) in the
[log](./glossary.md#log), an ordered list kept in your database. The log is how the chat history survives a
restart, how the dev tools show you what happened, and how costs are added up.

The program that runs Whorl and talks to your users is called the [host](./glossary.md#host). It might be a
web server, a terminal program or `whorl-dev`. It hands Whorl a message, and Whorl does the
rest.

This is page 2 of the [reading path](./start-here.md#the-reading-path).

## One turn, start to end

A user asks a weather agent, "Will it rain in Lisbon tomorrow?"

```mermaid
flowchart TD
  message([User message]) --> save[Save the message]
  save --> build[Build the request]
  build --> model[Call the model]
  model -->|asks for a tool| tool[Run the tool and save its result]
  tool --> build
  model -->|answers| answer([Save the answer and end the turn])
```

1. **Whorl saves the message** before it does anything else, so a crash cannot lose what the
   user said.
2. **It builds the request**: the system prompt, the conversation so far, and the tools the
   model may use. [How the prompt is built](./context-assembly.md) is the next page.
3. **It calls the model.** The model asks for the `get_forecast` tool with `Lisbon`.
4. **It runs the tool.** Your function returns "Light rain, high of 17°C", and Whorl saves
   that as the tool's result. That ends the first step.
5. **It builds a new request** with the tool's result in it, and calls the model again.
6. **The model answers.** The text appears on the user's screen as the model writes it. When
   it is complete, Whorl saves it and the turn ends.

## What Whorl writes down

That turn leaves these events in the log, among others:

| Event                      | What it says                                    |
| -------------------------- | ----------------------------------------------- |
| `message.appended`         | The user's message joined the conversation      |
| `run.started`              | Whorl began work on it                          |
| `context.assembled`        | What went into the request to the model         |
| `model.request.started`    | The request is about to go out                  |
| `model.response.completed` | The model finished, and how many tokens it used |
| `tool.call.started`        | The tool is about to run                        |
| `tool.call.completed`      | What the tool returned                          |
| `run.completed`            | The turn ended with an answer                   |

A [run](./glossary.md#run) is the log's name for the work Whorl does on one turn. Events are never edited or
removed one by one, so the log is a true history of what happened. The small pieces of text
that stream to the screen are not saved, because the finished answer holds all of them.
[A turn in detail](./turn-in-detail.md) shows every event in order.

## How a turn ends

Most turns end with an answer. A turn can also end in two other ways:

- **It fails.** The model's provider may be down, or a request may be too big. Whorl records
  the reason. If the user had already read part of an answer, Whorl keeps that part in the
  conversation, marked as interrupted.
- **It pauses.** Some tools wait for a person, such as one that needs
  [approval](./approving-tool-calls.md). The turn stops and carries on when the answer
  arrives, even if the server restarted in between.

A tool that fails does not end the turn. The model reads the error like any other result, and
can try something else or tell the user.

## Reading it back

You can look at what a turn wrote, and check that the log describes the request the model
really got. The chat example has a command for each. Start it with `pnpm chat` from a
clone of the Whorl repository ([its README](../examples/chat/README.md) lists the keys it
needs), send a message, then type one of these at its `you>` prompt:

- **`/log`** prints the events on the last turn's run stream.
- **`/verify`** rebuilds each request the last turn sent, and checks it against the log.

Both commands belong to the example's own code, so an agent you build does not have them.
For your own agent, the [dev tools](./devtools.md) show the same events and run the same
check, in the browser or with `whorl runs verify`.

The check is needed because the log never stores the request bytes. It stores a hash of
them, and enough detail to make them again. For each `context.assembled` event, `/verify`
reads the recorded choices, applies them to the same messages, and renders the request
again. Then it compares the hash of the new bytes with the hash in the record. A match
means the record covers exactly what the model saw. A mismatch means the record and the code have drifted apart, which would otherwise
go unnoticed. [The context record](./context-record.md) describes what it holds.

## Where to learn more

- [Building an agent](./user-guide.md) adds tools, slots, guardrails and skills to a real
  agent.
- [A turn in detail](./turn-in-detail.md) covers time limits, and exactly what is saved when.
- [Choosing settings per step](./step-settings.md) uses a different model or set of tools for
  part of a turn.
- [Running tool calls at the same time](./running-tools-at-once.md) speeds up a step that
  asks for several.

Next on the reading path: [How the prompt is built](./context-assembly.md).
