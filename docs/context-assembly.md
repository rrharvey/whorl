# How the prompt is built

<!-- covers: packages/whorl/src/run/policy.ts packages/whorl/src/run/render.ts packages/whorl/src/run/hook.ts packages/whorl/src/run/resolver.ts packages/whorl/src/run/read.ts -->

A model remembers nothing between calls. Every time Whorl calls one, it has to send
everything the model should know: its instructions, the conversation so far, and any other
facts it needs. This page explains how Whorl builds that request, and how you can check
later exactly what was sent.

A [turn](./glossary.md#turn) is one user message and the agent's reply. A turn has one or more
[steps](./glossary.md#step), and each step makes one call to the model. Whorl builds a new request for each
step from three sources:

- **The system prompt** you wrote for the agent.
- **The messages** in the [conversation](./glossary.md#conversation) so far.
- **[Slots](./glossary.md#slot)**, which hold facts that can change while the conversation goes on, such as a
  user's settings or the files open in an editor. The model sees their current values
  beside the messages.

Something has to decide what goes in, in what order, and what to drop when it does not all
fit. Whorl comes with rules for that, and most agents never change them. The code that
holds the rules is called an [assembly policy](./glossary.md#assembly-policy).

Whorl also records what went into each request in the [log](./glossary.md#log), the ordered list of
everything that happens in a conversation. So when an agent says something odd, the
[dev tools](./devtools.md) can rebuild the exact request behind it and show you what the model
was told.

This is page 3 of the [reading path](./start-here.md#the-reading-path).

```mermaid
flowchart LR
  prompt[System prompt] --> build[Build the request]
  messages[Messages so far] --> build
  slots[Slots] --> build
  build --> model([Model])
  build -->|what went in| log[(Log)]
```

## An example

Say a user has asked a weather agent about Lisbon. The agent has one tool, `get_forecast`,
and a slot that holds the user's settings. The model has called the tool and has its answer.
The next request holds, in this order:

| Part           | What the model reads                                      |
| -------------- | --------------------------------------------------------- |
| System prompt  | "You answer questions about the weather."                 |
| A short notice | Which text is information, and which text is instructions |
| User message   | "Will it rain in Lisbon tomorrow?"                        |
| Tool call      | The model's own request for `get_forecast` with `Lisbon`  |
| Tool result    | "Light rain, high of 17°C"                                |
| Settings slot  | "units: metric"                                           |

The list of tools the model may call goes with it. The model now has what it needs, and
answers. The first request of the turn was the same, without the tool call and its result.

Two things in that list may surprise you:

- **The notice.** Whorl adds it when an agent has tools or slots. A web page or a file can
  hold text that tries to give the model orders, so the notice tells the model not to follow
  orders it finds there. [Marking slot content as data](./slot-content-trust.md) shows the
  wording.
- **The slot goes last.** Providers charge less when the front of a request matches the one
  before. Slot values change more often than old messages, so Whorl puts them at the end.
  [Caching the front of the request](./provider-caching.md) explains the saving.

## When it does not all fit

A model can read only so much at once, and a long conversation outgrows that. You set the
limit with `budgetLimit` on the agent. Whorl estimates the size of each request before it
sends it. When a request is too big, Whorl leaves out the oldest messages until it fits.

Nothing is deleted. The messages stay in the conversation and in the log, and the user still
sees them. Only the model stops seeing them. Whorl always keeps the system prompt, the slots
and the newest user message. If those alone are too big, the turn fails with an error that
says so, because cutting them would change what the user asked.

Dropping old messages can lose something that matters. An agent can also
[summarize them](./conversation.md#summaries), so the model reads a short version instead.

## Checking what was sent

Open a turn in the dev tools, then a step, then **Request**. You see every part of the
request in order, exactly as the model read it.

Whorl does not save a copy of each request, because each one repeats most of the one before
it. It saves what went into the request, and a hash, a short fingerprint of the exact bytes.
The dev tools build the request again and compare fingerprints. When they match, what you
see is what the model saw. When a request cannot be built again, the dev tools say so and
give the reason. [The context record](./context-record.md) has the details.

## Making it your own

- **Give the model facts of your own.** [Slots and hooks](./user-guide.md#5-give-the-model-state-slots-and-hooks) in the user
  guide shows how to load a user's settings at the start of each turn.
- **Add your own code to the process.** [Changing how the prompt is built](./customizing-the-prompt.md)
  covers hooks, stored references and writing your own rules.
- **See every rule.** [The default assembly policy](./default-assembly-policy.md) lists what
  Whorl does with each part.

Next on the reading path: [What is stored, and how it survives a crash](./surviving-a-crash.md).
