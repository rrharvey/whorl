# The inspector

<!-- covers: packages/devtools/ui/src/** packages/devtools/src/context.ts packages/devtools/src/timeline.ts packages/devtools/src/runs.ts packages/devtools/src/report.ts packages/devtools/ui/src/run-report.ts -->

You sent your agent a message and the answer was wrong, slow or expensive. The inspector is where
you find out why. It is the large column beside the chat in `whorl-dev`, and it lists what the agent
did in the order it happened.

A closed row already says what happened there, so you can follow a whole answer without opening
anything. Open a row when you want the detail. Three questions bring most people here:

- **What exactly did the model receive?** Open a model row, then **Request**.
- **What did a tool get, and what did it return?** Open the tool's row.
- **Where did the time and the money go?** Read across the columns, then the last lines of the run.

## How to read it

Each message you send starts a [run](./glossary.md#run). Its row shows the message you sent. Under it
are the things the run did, and each starts with a colored square and a word:

- **model** is one call to the model. The row says what came back, such as "asked for weather".
- **tool** is a tool of yours that ran, with the arguments it was given.
- **outside call** is a call your tool's own code made and [recorded](./host-records.md), such as a
  paid search. It sits under the tool that made it.
- **check** is a [check on the reply](./checking-a-reply.md). It opens to the verdict, the reasons
  and any text the check held back.

The **status** column is blank when all went well, so a word there is worth reading. An orange `▲`
means the model was sent something you might not expect, such as a conversation with old messages
left out. The row says what, and Request shows where.

**in** and **out** are tokens, shown when there is room for them. **took** is how long the row lasted, and the bar shows when.

These figures are rounded. Hover over one, or open the row, for the exact number. A number that
wasn't recorded shows a dash or `not reported`, and a call with no known price says `no price`. A
plus sign after a cost means something is missing from it.

Hover over a label inside a row for an explanation. It ends with the name Whorl records the value
under, such as `stopReason`, so you can search the code or the log for it. The [Events view](#the-events-view) shows the
records themselves.

## The Events view

Press **Events** above the chat when you want to know exactly what was recorded, and in what order.
Each event is one row, under a heading for its run and its step. A row has the event's recorded
name, what happened in a few words, and the milliseconds since the run started. An orange line
marks where a run waited, such as `3.8 s until someone answered`.

- **The buttons at the top** hide every other kind of event. You can press more than one.
  "problems" shows what failed, was refused, was cancelled or was sent again.
- **A run's heading** hides that run's events, and shows them again.
- **A row**, when clicked, opens its record beside the list. Hover over a field's name to see what
  it means.

## Finding your way around

- **Click a row** to open or close it. Alt-click opens everything under it.
- **From the chat**, click a tool call or a run's line to jump to its row.
- **Keys:** `j` and `k` move up and down, the left and right arrows close and open.
- **Maximize** gives the inspector the whole window, which helps with a long request.
- **The address bar** keeps track of the open row, so you can bookmark it.
- **replay**, on an open run, sends the message again in a new conversation, with a changed system
  prompt if you like. Your tools don't run. Whorl answers their calls from the log.

## A tool call

The row opens to the **arguments** the model wrote and the **result** it read, one line each. Click
either name to see all of it. JSON is laid out with line breaks to make it easier to read. Press
**exact** to see it as it was recorded. The copy button always copies the exact text.

The **details** row comes next, named after the tool. It holds how long the tool itself took, who
allowed the call, its ids and its events. When calls ran at the same time, it names the others. The
outside calls the tool made come after it.

## An outside call

The row opens to what your code [recorded](./host-records.md): the kind, how it ended, what it cost
and how that was worked out, when it ran and the facts you added. Sections follow for whatever else
the record holds:

- **Request** and **Response** show a model call your tool made, when your code
  [recorded one](./host-records.md#recording-a-model-call). They list the system text, each message
  and its parts, the tool names, the settings and why the model stopped. The Request section opens
  by saying your code wrote it down. Whorl did not send that request, so it can't check it against
  what the model received, the way it does for its own.
- **Retries** lists each attempt that failed and was sent again, and **Failure** says how the call
  ended when it never worked.
- **Input** and **Output** show what any other call was given and what it answered.
- **Payload** shows anything else your code kept, as a tree.

The text of each message part is shown as the record holds it, with no line breaks added or spaces
removed.

## A model call

### Request

This is the request the model received, rebuilt from the log. Whorl kept a hash of the exact bytes,
and the first line says whether the rebuild matches it. If it matches, you are reading exactly what
was sent. If it doesn't, a warning says so, on the closed row too. If it can't be rebuilt, usually
because a [slot](./glossary.md#slot)'s source text has changed, you see the parts that were recorded.

**Parts** shows the request piece by piece: the system prompt, the conversation, the slots, then the
tools and settings. Each piece starts as one line, so a long conversation reads as a list. Click one
to see its exact text, or **open all**. Marks point out what isn't obvious:

- `added by Whorl`: Whorl wrote this part, such as the list of skills.
- `kept`: old, and still sent because a tool sets `keepNewestResults`.
- `cache breakpoint`: the model service was asked to cache up to here.
- `▲ changed since it was added`: the source of this slot value is different now.
- `summary of`: this text stands in for older messages.

When Whorl left something out, an orange line marks the spot. For old messages, "show them" shows
what the model didn't see.

**Body** shows the raw request, with search and a copy button.

### Response, Usage and timing, and Changes

- **Response** shows what the model wrote and the tools it asked for. An error, or a reply that was
  cut short, comes first. If a check ran on the reply, its verdict follows. Ids and other small facts
  are under "response details".
- **Usage and timing** shows what the call cost, split by kind of token. Then it splits the time into
  building the request, waiting for the first token, and writing. It lists every retry. The token
  counts exactly as the model service sent them are under "token details".
- **Changes since the last request** compares the request with the one before it. Model services
  charge less for a start that hasn't changed, so look here when caching isn't helping. It shows how
  much of the start is the same, then what was added. The first request has no such row.

## The run as a whole

An open run ends with three lines about all of it. Open one for the exact figures:

- **Who and when**: how the run started and ended, who asked for it, and the error if it failed.
- **Time**: every millisecond, split by kind of work. The parts add up to the run's full time.
- **Cost**: the full cost and what makes it up.

A run that needs a person has one more row, **Waiting for an answer**, with a form or Approve and
Decline buttons.

### How cost adds up

A run's cost counts its own model calls, the outside calls you recorded, and any run it started,
such as a summary. Each is counted once. A total that is missing something ends in a plus sign or
says "at least", and hovering says what is missing. Without a
[price list](./configuring-an-agent.md#showing-what-it-costs), you see tokens and no money.

### How time adds up

Each moment goes to the innermost thing that was running. An outside call's time is part of its
tool's time, and isn't added again. The wait for a person has its own part, so a run that waited an
hour for an approval doesn't look slow.

## The whole conversation

The first row adds up every run. Open it for tables of where the money went by model, by tool and by
kind of outside call.

## The same answers in the terminal

Most sections end with the command that prints the same thing as JSON, with a copy button. A coding
agent can run them to look into a problem on its own:

- `whorl runs request` prints the rebuilt request.
- `whorl runs report <runId> --conversation <id>` prints a run's cost and time.
- `whorl conversations report <conversationId>` does the same for a conversation.
- `whorl runs trace <runId> --step N` prints one step, and under `hostRecords` each outside call
  with everything its record holds.

Add `--config <path>` to include prices and your recorded outside calls.

The reasons for this layout are in records
[0049](./decisions/0049-the-inspector-is-one-outline.md) and
[0079](./decisions/0079-a-closed-row-says-what-happened.md).

## Open issues

- Provider request id ([#77](https://github.com/rrharvey/whorl/issues/77))
- Time for each hook and resolver ([#83](https://github.com/rrharvey/whorl/issues/83))
- A run id for slot resolvers ([#84](https://github.com/rrharvey/whorl/issues/84))
- Time to first token of the last attempt ([#85](https://github.com/rrharvey/whorl/issues/85))
- The tool call that started a run beneath ([#86](https://github.com/rrharvey/whorl/issues/86))
- Budget fill, with a budget that fits the model
  ([#117](https://github.com/rrharvey/whorl/issues/117))
